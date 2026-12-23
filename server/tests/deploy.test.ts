import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import {
  applyPlatformDefaults,
  parseTrustProxy,
  productionConfigProblems,
  productionConfigWarnings,
} from '../src/deploy/productionConfig.js';
import { PAGE_CSP } from '../src/deploy/staticClient.js';
import { closeStores, freshStore } from './helpers/store.js';

/** Deployment (S4.6): production config checks, trust proxy, serving the built client. */

const RENDER_OK: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  RENDER: 'true',
  RENDER_EXTERNAL_URL: 'https://voe.onrender.com',
  DATABASE_URL: 'postgres://u:p@db/voe',
  SILEXX_MODE: 'off',
};

const withDefaults = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const copy = { ...env };
  applyPlatformDefaults(copy);
  return copy;
};

describe('production config', () => {
  it('derives PUBLIC_URL, ALLOWED_ORIGINS and TRUST_PROXY on Render', () => {
    const env = withDefaults(RENDER_OK);
    expect(env['PUBLIC_URL']).toBe('https://voe.onrender.com');
    expect(env['ALLOWED_ORIGINS']).toBe('https://voe.onrender.com');
    expect(env['TRUST_PROXY']).toBe('1');
    expect(productionConfigProblems(env)).toEqual([]);
  });

  it('never overrides values that are set', () => {
    const env = withDefaults({
      ...RENDER_OK,
      PUBLIC_URL: 'https://orders.example.com',
      ALLOWED_ORIGINS: 'https://orders.example.com',
      TRUST_PROXY: '2',
    });
    expect(env['PUBLIC_URL']).toBe('https://orders.example.com');
    expect(env['TRUST_PROXY']).toBe('2');
  });

  it('does nothing outside production', () => {
    expect(productionConfigProblems({ NODE_ENV: 'development' })).toEqual([]);
    expect(productionConfigWarnings({})).toEqual([]);
  });

  it('refuses a production start without DATABASE_URL or PUBLIC_URL', () => {
    const problems = productionConfigProblems({ NODE_ENV: 'production' });
    expect(problems.some((p) => p.startsWith('DATABASE_URL'))).toBe(true);
    expect(problems.some((p) => p.startsWith('PUBLIC_URL'))).toBe(true);
  });

  it('requires https except on localhost', () => {
    const base = { NODE_ENV: 'production', DATABASE_URL: 'x' };
    expect(
      productionConfigProblems(
        withDefaults({ ...base, PUBLIC_URL: 'http://orders.example.com' }),
      ).join(),
    ).toMatch(/https/);
    expect(
      productionConfigProblems(withDefaults({ ...base, PUBLIC_URL: 'http://localhost:8080' })),
    ).toEqual([]);
  });

  it('refuses COOKIE_SECURE=false on a real host, and an origin list without PUBLIC_URL', () => {
    expect(
      productionConfigProblems(withDefaults({ ...RENDER_OK, COOKIE_SECURE: 'false' })).join(),
    ).toMatch(/COOKIE_SECURE/);
    expect(
      productionConfigProblems(
        withDefaults({ ...RENDER_OK, ALLOWED_ORIGINS: 'https://other.example.com' }),
      ).join(),
    ).toMatch(/ALLOWED_ORIGINS/);
  });

  it('keeps Silexx and the local model off Render, naming variables but never values', () => {
    const problems = productionConfigProblems(
      withDefaults({
        ...RENDER_OK,
        SILEXX_MODE: 'live',
        SILEXX_PASSWORD: 'hunter2-secret',
        SILEXX_HOST: 'h',
        LLM_BASE_URL: 'https://api.example.com/v1',
      }),
    );
    const text = problems.join('\n');
    expect(text).toMatch(/SILEXX_MODE must be off/);
    expect(text).toMatch(/SILEXX_PASSWORD, SILEXX_HOST/);
    expect(text).toMatch(/LLM_BASE_URL must be unset or loopback/);
    expect(text).not.toContain('hunter2-secret');
  });

  it('allows an unset or loopback LLM_BASE_URL on Render, refuses any other host', () => {
    for (const ok of [undefined, 'http://localhost:11434/v1', 'http://127.0.0.1:11434/v1', 'http://[::1]:11434/v1'])
      expect(productionConfigProblems(withDefaults({ ...RENDER_OK, LLM_BASE_URL: ok }))).toEqual([]);
    for (const bad of ['http://10.0.0.5:11434/v1', 'https://llm.internal/v1', 'not a url'])
      expect(productionConfigProblems(withDefaults({ ...RENDER_OK, LLM_BASE_URL: bad })).join()).toMatch(
        /LLM_BASE_URL must be unset or loopback/,
      );
  });

  it('warns (does not refuse) when Google sign-in is not configured', () => {
    const env = withDefaults(RENDER_OK);
    expect(productionConfigProblems(env)).toEqual([]);
    expect(productionConfigWarnings(env).join()).toMatch(/GOOGLE_CLIENT_ID/);
  });

  it('parses TRUST_PROXY into what Express expects', () => {
    expect(parseTrustProxy(undefined)).toBeUndefined();
    expect(parseTrustProxy('')).toBeUndefined();
    expect(parseTrustProxy('1')).toBe(1);
    expect(parseTrustProxy('true')).toBe(true);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('loopback')).toBe('loopback');
  });
});

// ── HTTP ──────────────────────────────────────────────────────────────────────

describe('HTTP', () => {
  const saved = { ...process.env };
  let server: Server | undefined;
  let base: string;
  let dir: string;

  async function start(env: Record<string, string>): Promise<void> {
    Object.assign(process.env, env);
    const app = createApp();
    app.get('/whoami', (req, res) => {
      res.json({ ip: req.ip, secure: req.secure });
    });
    const s = app.listen(0);
    server = s;
    await new Promise((r) => s.once('listening', r));
    base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  }

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'voe-client-'));
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html><div id="root"></div>');
    mkdirSync(path.join(dir, 'assets'));
    writeFileSync(path.join(dir, 'assets', 'index-abc123.js'), 'console.log(1)');
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await freshStore();
  });

  afterEach(async () => {
    const s = server;
    server = undefined;
    if (s) await new Promise((r) => s.close(r));
    await closeStores();
    process.env = { ...saved };
  });

  describe('one-origin hosting', () => {
    it('serves the client with a page CSP, and the API keeps its own headers', async () => {
      await start({ CLIENT_DIST_DIR: dir, NODE_ENV: 'production' });

      const page = await fetch(`${base}/`);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain('<div id="root">');
      expect(page.headers.get('content-security-policy')).toBe(PAGE_CSP);
      expect(page.headers.get('cache-control')).toBe('no-cache');
      expect(page.headers.get('strict-transport-security')).toMatch(/max-age=31536000/);

      const deepLink = await fetch(`${base}/drafts/123?x=1`);
      expect(deepLink.status).toBe(200);
      expect(await deepLink.text()).toContain('<div id="root">');

      const asset = await fetch(`${base}/assets/index-abc123.js`);
      expect(asset.status).toBe(200);
      expect(asset.headers.get('cache-control')).toMatch(/immutable/);

      const health = await fetch(`${base}/api/health`);
      expect(health.status).toBe(200);
      expect(health.headers.get('content-security-policy')).toBe(
        "default-src 'none'; frame-ancestors 'none'",
      );

      const session = await fetch(`${base}/api/auth/session`);
      expect(session.status).toBe(401);

      const unknown = await fetch(`${base}/api/nope`);
      expect(unknown.status).toBe(404);
      expect(await unknown.json()).toEqual({ error: 'Not found.', code: 'NOT_FOUND' });
    });

    it('does not serve the client when not configured (development)', async () => {
      await start({ NODE_ENV: 'test' });
      expect((await fetch(`${base}/`)).status).toBe(404);
    });

    it('without Google keys, the sign-in start route sends people back with a reason', async () => {
      await start({ CLIENT_DIST_DIR: dir, GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' });
      const res = await fetch(`${base}/api/auth/google/start`, { redirect: 'manual' });
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('/?signin_error=unavailable');
    });
  });

  describe('trust proxy', () => {
    it('TRUST_PROXY=1 trusts exactly one hop: the address the proxy saw, and its https', async () => {
      await start({ TRUST_PROXY: '1' });
      const res = await fetch(`${base}/whoami`, {
        headers: { 'X-Forwarded-For': '6.6.6.6, 203.0.113.7', 'X-Forwarded-Proto': 'https' },
      });
      // The client-supplied 6.6.6.6 is ignored; the proxy-appended address is used.
      expect(await res.json()).toEqual({ ip: '203.0.113.7', secure: true });
    });

    it('no TRUST_PROXY: forwarded headers are ignored', async () => {
      await start({ TRUST_PROXY: '' });
      const res = await fetch(`${base}/whoami`, {
        headers: { 'X-Forwarded-For': '203.0.113.7', 'X-Forwarded-Proto': 'https' },
      });
      const body = (await res.json()) as { ip: string; secure: boolean };
      expect(body.ip).not.toBe('203.0.113.7');
      expect(body.secure).toBe(false);
    });
  });
});
