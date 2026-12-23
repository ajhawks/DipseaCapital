import { jest } from '@jest/globals';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../src/app.js';
import { createUser } from '../src/services/auth/authService.js';
import { hashPassword, passwordProblem, verifyPassword } from '../src/services/auth/passwords.js';
import { base32Decode, base32Encode, stepAt, totpCode, verifyTotp } from '../src/services/auth/totp.js';
import { createDrafts } from '../src/services/drafts/draftService.js';
import type { Store } from '../src/services/store/store.js';
import { closeStores, freshStore } from './helpers/store.js';

// ── primitives ────────────────────────────────────────────────────────────────

describe('TOTP (RFC 6238)', () => {
  // RFC 6238 appendix B, SHA-1, secret "12345678901234567890"; 6-digit codes are the last 6 digits.
  const SECRET = base32Encode(Buffer.from('12345678901234567890'));
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
  ])('t=%i → %s', (t, code) => {
    expect(totpCode(SECRET, stepAt(t))).toBe(code);
  });

  it('round-trips base32', () => {
    const buf = Buffer.from('any bytes \u00ff\u0000 here');
    expect(base32Decode(base32Encode(buf))).toEqual(buf);
  });

  it('accepts ±1 step for clock drift, nothing wider', () => {
    const now = 1_700_000_000;
    expect(verifyTotp(SECRET, totpCode(SECRET, stepAt(now) - 1), now)).not.toBeNull();
    expect(verifyTotp(SECRET, totpCode(SECRET, stepAt(now) + 1), now)).not.toBeNull();
    expect(verifyTotp(SECRET, totpCode(SECRET, stepAt(now) - 2), now)).toBeNull();
    expect(verifyTotp(SECRET, 'abc123', now)).toBeNull();
  });

  it('refuses a code from a step already used (replay)', () => {
    const now = 1_700_000_000;
    const code = totpCode(SECRET, stepAt(now));
    const used = verifyTotp(SECRET, code, now) as number;
    expect(verifyTotp(SECRET, code, now, used)).toBeNull();
  });
});

describe('passwords', () => {
  it('hashes with a random salt and verifies', async () => {
    const a = await hashPassword('correct horse battery');
    const b = await hashPassword('correct horse battery');
    expect(a).not.toBe(b);
    expect(a.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('correct horse battery', a)).toBe(true);
    expect(await verifyPassword('wrong horse battery', a)).toBe(false);
  });

  it('enforces length and no-username policy', () => {
    expect(passwordProblem('short', 'amogh')).toMatch(/12 characters/);
    expect(passwordProblem('amogh-is-the-best-1', 'amogh')).toMatch(/username/);
    expect(passwordProblem('a long enough passphrase', 'amogh')).toBeUndefined();
  });
});

// ── HTTP sign-in flow ─────────────────────────────────────────────────────────

let server: Server;
let base: string;
const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'a perfectly long password';

/** Minimal cookie jar: a browser stand-in for one user. */
class Client {
  cookies = new Map<string, string>();
  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(base + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const [k, v] = (pair as string).split('=');
      if (/Max-Age=0/.test(c)) this.cookies.delete(k as string);
      else this.cookies.set(k as string, v as string);
    }
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: res.status, json, setCookie: res.headers.getSetCookie(), headers: res.headers };
  }
}

const codeFor = (secret: string, offsetSteps = 0) => totpCode(secret, stepAt(Date.now() / 1000) + offsetSteps);

/** Password + enrollment for a fresh user; returns the client and the TOTP secret. */
async function signUpAndIn(username: string): Promise<{ c: Client; secret: string }> {
  await createUser(username, PASSWORD, 'test');
  const c = new Client();
  const login = await c.call('POST', '/api/auth/login', { username, password: PASSWORD });
  expect(login.json['next']).toBe('enroll');
  const secret = (login.json['enrollment'] as { secret: string }).secret;
  expect((await c.call('POST', '/api/auth/mfa', { code: codeFor(secret) })).status).toBe(200);
  return { c, secret };
}

let store: Store;

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.close();
  await closeStores();
});

beforeEach(async () => {
  store = await freshStore();
  process.env['LOGIN_RATE_LIMIT_PER_MINUTE'] = '10000';
  delete process.env['SESSION_IDLE_MINUTES'];
});

describe('sign-in', () => {
  it('fails closed: no session → 401 on every protected route; health stays public', async () => {
    const c = new Client();
    expect((await c.call('GET', '/api/drafts')).status).toBe(401);
    expect((await c.call('POST', '/api/parse', { transcript: 'buy 1 AAPL at market' })).status).toBe(401);
    expect((await c.call('GET', '/api/auth/session')).status).toBe(401);
    expect((await c.call('GET', '/api/health')).status).toBe(200);
  });

  it('gives the same answer for a wrong password and an unknown user', async () => {
    await createUser('alice', PASSWORD, 'test');
    const wrong = await new Client().call('POST', '/api/auth/login', { username: 'alice', password: 'not the password' });
    const unknown = await new Client().call('POST', '/api/auth/login', { username: 'nobody', password: PASSWORD });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.json['error']).toBe(unknown.json['error']);
  });

  it('first sign-in: password → QR enrollment → code → session', async () => {
    await createUser('alice', PASSWORD, 'test');
    const c = new Client();
    const login = await c.call('POST', '/api/auth/login', { username: 'Alice', password: PASSWORD });
    expect(login.status).toBe(200);
    expect(login.json['next']).toBe('enroll');
    const enrollment = login.json['enrollment'] as { qrDataUrl: string; secret: string };
    expect(enrollment.qrDataUrl.startsWith('data:image/png;base64,')).toBe(true);

    // The pending cookie is httpOnly + Strict and is not a session.
    expect(login.setCookie.join()).toMatch(/sid_pending=.*HttpOnly; SameSite=Strict/);
    expect((await c.call('GET', '/api/drafts')).status).toBe(401);

    expect((await c.call('POST', '/api/auth/mfa', { code: '000000' })).json['code']).toBe('INVALID_CODE');
    const ok = await c.call('POST', '/api/auth/mfa', { code: codeFor(enrollment.secret) });
    expect(ok.status).toBe(200);
    expect(ok.setCookie.join()).toMatch(/sid=.*Path=\/api.*HttpOnly; SameSite=Strict/);
    expect((await c.call('GET', '/api/auth/session')).json['userId']).toBe('alice');
    expect((await c.call('GET', '/api/drafts')).status).toBe(200);

    const events = (await store.auditRows()).map((r) => r.event);
    expect(events).toEqual(expect.arrayContaining(['AUTH_USER_CREATED', 'AUTH_LOGIN_FAILED', 'AUTH_MFA_ENROLLED', 'AUTH_LOGIN_SUCCEEDED']));
  });

  it('later sign-ins ask for a code (no QR) and refuse a replayed code', async () => {
    // Pin the clock mid-step so a 30 s boundary can't fall inside the test.
    const t0 = Math.floor(Date.now() / 30_000) * 30_000 + 10_000;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(t0);
    const { c, secret } = await signUpAndIn('bob');
    await c.call('POST', '/api/auth/logout');
    expect((await c.call('GET', '/api/drafts')).status).toBe(401);

    const again = await c.call('POST', '/api/auth/login', { username: 'bob', password: PASSWORD });
    expect(again.json).toEqual({ next: 'mfa' });
    // The code just used at enrollment is refused; the next step's code works.
    expect((await c.call('POST', '/api/auth/mfa', { code: codeFor(secret) })).json['code']).toBe('INVALID_CODE');
    expect((await c.call('POST', '/api/auth/mfa', { code: codeFor(secret, 1) })).status).toBe(200);
    clock.mockRestore();
  });

  it('a stolen password alone is not enough', async () => {
    await signUpAndIn('carol');
    const attacker = new Client();
    await attacker.call('POST', '/api/auth/login', { username: 'carol', password: PASSWORD });
    expect((await attacker.call('GET', '/api/drafts')).status).toBe(401);
    expect((await attacker.call('POST', '/api/auth/mfa', { code: '123456' })).status).toBe(401);
  });

  it('locks the account after 5 failures, even for the right password, and audits it', async () => {
    await createUser('dave', PASSWORD, 'test');
    for (let i = 0; i < 5; i++) await new Client().call('POST', '/api/auth/login', { username: 'dave', password: 'wrong password!!' });
    const locked = await new Client().call('POST', '/api/auth/login', { username: 'dave', password: PASSWORD });
    expect(locked.status).toBe(423);
    expect(locked.json['code']).toBe('ACCOUNT_LOCKED');
    expect((await store.auditRows()).map((r) => r.event)).toContain('AUTH_ACCOUNT_LOCKED');
  });

  it('expiry mid-review blocks confirm; drafts survive re-login', async () => {
    const { c, secret } = await signUpAndIn('erin');
    const [draft] = await createDrafts('erin', [
      { fields: { side: 'BUY', quantity: 10, symbol: 'MSFT', orderType: 'MARKET', assetClass: 'EQUITY' }, rawSymbol: 'MSFT' },
    ]);

    process.env['SESSION_IDLE_MINUTES'] = '0.0001'; // 6 ms
    await new Promise((r) => setTimeout(r, 20));
    const confirm = await c.call('POST', `/api/drafts/${draft!.id}/confirm`, { version: draft!.version });
    expect(confirm.status).toBe(401);

    delete process.env['SESSION_IDLE_MINUTES'];
    await c.call('POST', '/api/auth/login', { username: 'erin', password: PASSWORD });
    await c.call('POST', '/api/auth/mfa', { code: codeFor(secret, 1) });
    const list = await c.call('GET', '/api/drafts');
    const drafts = list.json['drafts'] as { id: string; state: string }[];
    expect(drafts.map((d) => [d.id, d.state])).toEqual([[draft!.id, 'awaiting_confirmation']]);
  });

  it("scopes data to the session user: one user never sees another's drafts", async () => {
    const { c: frank } = await signUpAndIn('frank');
    await createDrafts('grace', [
      { fields: { side: 'SELL', quantity: 5, symbol: 'TSLA', orderType: 'MARKET', assetClass: 'EQUITY' }, rawSymbol: 'TSLA' },
    ]);
    expect((await frank.call('GET', '/api/drafts')).json['drafts']).toEqual([]);
  });

  it('refuses state-changing requests from a foreign origin (CSRF)', async () => {
    await createUser('heidi', PASSWORD, 'test');
    const r = await new Client().call('POST', '/api/auth/login', { username: 'heidi', password: PASSWORD }, { Origin: 'https://evil.example' });
    expect(r.status).toBe(403);
    expect(r.json['code']).toBe('FORBIDDEN_ORIGIN');
  });

  it('sends security headers and never caches API responses', async () => {
    const r = await new Client().call('GET', '/api/health');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('x-frame-options')).toBe('DENY');
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('x-powered-by')).toBeNull();
  });

  it('rate-limits sign-in attempts per client', async () => {
    process.env['LOGIN_RATE_LIMIT_PER_MINUTE'] = '1';
    const c = new Client();
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) statuses.push((await c.call('POST', '/api/auth/login', { username: 'x', password: 'y'.repeat(12) })).status);
    expect(statuses).toContain(429);
  });

  it('never stores secrets or passwords in the audit log', async () => {
    const { secret } = await signUpAndIn('ivan');
    const audit = JSON.stringify(await store.auditRows());
    expect(audit).not.toContain(PASSWORD);
    expect(audit).not.toContain(secret);
  });
});
