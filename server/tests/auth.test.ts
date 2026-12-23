import { jest } from '@jest/globals';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../src/app.js';
import { addUser } from '../src/services/auth/authService.js';
import { clearOidcCache } from '../src/services/auth/google.js';
import { looksLikeBackupCode, newBackupCode, normalizeBackupCode } from '../src/services/auth/secrets.js';
import { base32Decode, base32Encode, stepAt, totpCode, verifyTotp } from '../src/services/auth/totp.js';
import { createDrafts } from '../src/services/drafts/draftService.js';
import type { Store } from '../src/services/store/store.js';
import { closeStores, freshStore } from './helpers/store.js';
import { MockGoogle, type MockIdentity } from './helpers/mockGoogle.js';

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

describe('backup codes', () => {
  it('are 60-bit, readable, and tolerant of case, spaces and dashes', () => {
    const c = newBackupCode();
    expect(c).toMatch(/^[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}$/);
    expect(normalizeBackupCode(` ${c.toUpperCase().replace(/-/g, ' ')} `)).toBe(c);
    expect(looksLikeBackupCode(c)).toBe(true);
    expect(looksLikeBackupCode('123456')).toBe(false);
  });
});

// ── HTTP sign-in flow ─────────────────────────────────────────────────────────

const DOMAIN = 'dipseacapital.com';
const ORIGIN = 'http://localhost:3000';
let server: Server;
let base: string;
const google = new MockGoogle();
let store: Store;

/** Minimal browser stand-in for one person: cookie jar, no automatic redirects. */
class Client {
  cookies = new Map<string, string>();
  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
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
    return { status: res.status, json, setCookie: res.headers.getSetCookie(), headers: res.headers, location: res.headers.get('location') ?? '' };
  }
}

const person = (local: string, extra: Partial<MockIdentity> = {}): MockIdentity => ({
  sub: `sub-${local}`,
  email: `${local}@${DOMAIN}`,
  hd: DOMAIN,
  emailVerified: true,
  ...extra,
});

/** The Google leg: start → (Google picks the account) → callback. Returns where the app sent the browser. */
async function googleLeg(c: Client, who: MockIdentity): Promise<string> {
  const start = await c.call('GET', '/api/auth/google/start');
  expect(start.status).toBe(302);
  const back = await c.call('GET', google.authorize(start.location, who));
  expect(back.status).toBe(302);
  return back.location;
}

const codeFor = (secret: string, offsetSteps = 0) => totpCode(secret, stepAt(Date.now() / 1000) + offsetSteps);

/** Admin-added user signs in for the first time: Google → QR enrollment → code. */
async function enroll(local: string, isAdmin = false): Promise<{ c: Client; secret: string; backupCodes: string[] }> {
  await addUser(`${local}@${DOMAIN}`, isAdmin, 'test');
  const c = new Client();
  expect(await googleLeg(c, person(local))).toBe('/');
  const pending = await c.call('GET', '/api/auth/pending');
  expect(pending.json['next']).toBe('enroll');
  const secret = (pending.json['enrollment'] as { secret: string }).secret;
  const done = await c.call('POST', '/api/auth/mfa', { code: codeFor(secret) });
  expect(done.status).toBe(200);
  return { c, secret, backupCodes: done.json['backupCodes'] as string[] };
}

const events = async () => (await store.auditRows()).map((r) => r.event);

beforeAll(async () => {
  await google.start();
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Object.assign(process.env, {
    GOOGLE_CLIENT_ID: google.clientId,
    GOOGLE_CLIENT_SECRET: google.clientSecret,
    GOOGLE_ISSUER: google.base,
    PUBLIC_URL: base,
    ALLOWED_GOOGLE_DOMAIN: DOMAIN,
  });
  clearOidcCache();
});

afterAll(async () => {
  server.close();
  await google.stop();
  await closeStores();
  for (const k of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_ISSUER', 'PUBLIC_URL', 'ALLOWED_GOOGLE_DOMAIN']) delete process.env[k];
});

beforeEach(async () => {
  store = await freshStore();
  process.env['LOGIN_RATE_LIMIT_PER_MINUTE'] = '10000';
  delete process.env['SESSION_IDLE_MINUTES'];
});

describe('sign-in with Google + authenticator', () => {
  it('fails closed: no session → 401 on every protected route; health stays public', async () => {
    const c = new Client();
    expect((await c.call('GET', '/api/drafts')).status).toBe(401);
    expect((await c.call('POST', '/api/parse', { transcript: 'buy 1 AAPL at market' })).status).toBe(401);
    expect((await c.call('GET', '/api/auth/session')).status).toBe(401);
    expect((await c.call('GET', '/api/admin/users')).status).toBe(401);
    expect((await c.call('GET', '/api/health')).status).toBe(200);
  });

  it('starts Google sign-in with PKCE (S256), state, nonce and the domain hint; binds it to this browser', async () => {
    const start = await new Client().call('GET', '/api/auth/google/start');
    const u = new URL(start.location);
    expect(u.origin).toBe(google.base);
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    for (const p of ['code_challenge', 'state', 'nonce']) expect((u.searchParams.get(p) ?? '').length).toBeGreaterThan(20);
    expect(u.searchParams.get('hd')).toBe(DOMAIN);
    expect(u.searchParams.get('scope')).toBe('openid email');
    expect(u.searchParams.get('redirect_uri')).toBe(`${base}/api/auth/google/callback`);
    expect(start.setCookie.join()).toMatch(/oauth_tx=.*Path=\/api\/auth\/google.*HttpOnly; SameSite=Lax/);
  });

  it('first sign-in: Google → QR enrollment → code → session, with 10 one-time backup codes', async () => {
    await addUser(`alice@${DOMAIN}`, false, 'test');
    const c = new Client();
    expect(await googleLeg(c, person('alice'))).toBe('/');
    // Google alone is not a session.
    expect((await c.call('GET', '/api/drafts')).status).toBe(401);
    expect((await c.call('GET', '/api/auth/session')).status).toBe(401);

    const pending = await c.call('GET', '/api/auth/pending');
    expect(pending.json).toMatchObject({ next: 'enroll', email: `alice@${DOMAIN}` });
    const enrollment = pending.json['enrollment'] as { qrDataUrl: string; secret: string };
    expect(enrollment.qrDataUrl.startsWith('data:image/png;base64,')).toBe(true);
    // The QR stays the same on reload.
    expect(((await c.call('GET', '/api/auth/pending')).json['enrollment'] as { secret: string }).secret).toBe(enrollment.secret);

    expect((await c.call('POST', '/api/auth/mfa', { code: '000000' })).json['code']).toBe('INVALID_CODE');
    const ok = await c.call('POST', '/api/auth/mfa', { code: codeFor(enrollment.secret) });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ userId: `alice@${DOMAIN}`, isAdmin: false });
    expect(ok.json['backupCodes']).toHaveLength(10);
    expect(ok.setCookie.join()).toMatch(/sid=.*Path=\/api.*HttpOnly; SameSite=Strict/);
    expect((await c.call('GET', '/api/drafts')).status).toBe(200);
    expect(await events()).toEqual(expect.arrayContaining(['AUTH_USER_CREATED', 'AUTH_GOOGLE_SIGNIN', 'AUTH_LOGIN_FAILED', 'AUTH_MFA_ENROLLED', 'AUTH_LOGIN_SUCCEEDED']));
  });

  it.each([
    ['a personal Gmail account', person('mallory', { email: 'mallory@gmail.com', hd: undefined })],
    ['a company email without the Workspace claim', person('mallory', { hd: undefined })],
    ['a Workspace account whose email is unverified', person('mallory', { emailVerified: false })],
    ['another Workspace domain', person('mallory', { email: 'mallory@evil.example', hd: 'evil.example' })],
  ])('refuses %s (wrong_domain), even if the email was allowlisted', async (_label, who) => {
    await addUser(`mallory@${DOMAIN}`, false, 'test');
    const c = new Client();
    expect(await googleLeg(c, who)).toBe('/?signin_error=wrong_domain');
    expect(c.cookies.has('sid_pending')).toBe(false);
    expect(await events()).toContain('AUTH_DOMAIN_REJECTED');
  });

  it('refuses a valid company account that no admin added (not_allowed), and audits it', async () => {
    const c = new Client();
    expect(await googleLeg(c, person('stranger'))).toBe('/?signin_error=not_allowed');
    expect(c.cookies.has('sid_pending')).toBe(false);
    expect(await events()).toContain('AUTH_NOT_ALLOWLISTED');
  });

  it('refuses a different Google account that later appears with the same email', async () => {
    const { c } = await enroll('bob');
    await c.call('POST', '/api/auth/logout');
    expect(await googleLeg(new Client(), person('bob', { sub: 'someone-else' }))).toBe('/?signin_error=not_allowed');
  });

  it('a Google callback only works once, and only in the browser that started it', async () => {
    await addUser(`carol@${DOMAIN}`, false, 'test');
    const c = new Client();
    const start = await c.call('GET', '/api/auth/google/start');
    const callback = google.authorize(start.location, person('carol'));
    // Another browser (no oauth_tx cookie) can't complete it.
    expect((await new Client().call('GET', callback)).location).toBe('/?signin_error=expired');
    // The starting browser's state was not consumed by that attempt? It was never looked up, so it still works once.
    expect((await c.call('GET', callback)).location).toBe('/');
    // Replaying the same callback fails.
    expect((await c.call('GET', callback)).location).toBe('/?signin_error=expired');
  });

  it('rejects a callback whose state was tampered with', async () => {
    await addUser(`dan@${DOMAIN}`, false, 'test');
    const c = new Client();
    const start = await c.call('GET', '/api/auth/google/start');
    const callback = google.authorize(start.location, person('dan')).replace(/state=[^&]+/, 'state=forged');
    expect((await c.call('GET', callback)).location).toBe('/?signin_error=google_failed');
  });

  it('later sign-ins ask for a code (no QR) and refuse a replayed code', async () => {
    const t0 = Math.floor(Date.now() / 30_000) * 30_000 + 10_000; // mid-step, so no boundary inside the test
    const clock = jest.spyOn(Date, 'now').mockReturnValue(t0);
    try {
      const { c, secret } = await enroll('erin');
      await c.call('POST', '/api/auth/logout');
      expect((await c.call('GET', '/api/drafts')).status).toBe(401);
      expect(await googleLeg(c, person('erin'))).toBe('/');
      expect((await c.call('GET', '/api/auth/pending')).json).toEqual({ next: 'mfa', email: `erin@${DOMAIN}` });
      expect((await c.call('POST', '/api/auth/mfa', { code: codeFor(secret) })).json['code']).toBe('INVALID_CODE');
      expect((await c.call('POST', '/api/auth/mfa', { code: codeFor(secret, 1) })).status).toBe(200);
    } finally {
      clock.mockRestore();
    }
  });

  it('a backup code signs in once, then never again', async () => {
    const { c, backupCodes } = await enroll('frank');
    await c.call('POST', '/api/auth/logout');
    const code = backupCodes[3] as string;
    await googleLeg(c, person('frank'));
    const ok = await c.call('POST', '/api/auth/mfa', { code: code.toUpperCase().replace(/-/g, ' ') });
    expect(ok.status).toBe(200);
    expect(ok.json['backupCodes']).toBeUndefined();
    await c.call('POST', '/api/auth/logout');
    await googleLeg(c, person('frank'));
    expect((await c.call('POST', '/api/auth/mfa', { code })).json['code']).toBe('INVALID_CODE');
    expect(await events()).toContain('AUTH_BACKUP_CODE_USED');
  });

  it('locks the account after 5 wrong codes; while locked, Google sign-in is refused too', async () => {
    const { c } = await enroll('grace');
    await c.call('POST', '/api/auth/logout');
    await googleLeg(c, person('grace'));
    for (let i = 0; i < 5; i++) await c.call('POST', '/api/auth/mfa', { code: '000000' });
    expect((await c.call('POST', '/api/auth/mfa', { code: '000000' })).status).toBe(423);
    expect(await googleLeg(new Client(), person('grace'))).toBe('/?signin_error=locked');
    expect(await events()).toContain('AUTH_ACCOUNT_LOCKED');
  });

  it('expiry mid-review blocks confirm; drafts survive re-login', async () => {
    const { c, secret } = await enroll('heidi');
    const [draft] = await createDrafts(`heidi@${DOMAIN}`, [
      { fields: { side: 'BUY', quantity: 10, symbol: 'MSFT', orderType: 'MARKET', assetClass: 'EQUITY' }, rawSymbol: 'MSFT' },
    ]);
    process.env['SESSION_IDLE_MINUTES'] = '0.0001'; // 6 ms
    await new Promise((r) => setTimeout(r, 20));
    expect((await c.call('POST', `/api/drafts/${draft!.id}/confirm`, { version: draft!.version })).status).toBe(401);

    delete process.env['SESSION_IDLE_MINUTES'];
    await googleLeg(c, person('heidi'));
    await c.call('POST', '/api/auth/mfa', { code: codeFor(secret, 1) });
    const drafts = (await c.call('GET', '/api/drafts')).json['drafts'] as { id: string; state: string }[];
    expect(drafts.map((d) => [d.id, d.state])).toEqual([[draft!.id, 'awaiting_confirmation']]);
  });

  it("scopes data to the session user: one user never sees another's drafts", async () => {
    const { c } = await enroll('ivan');
    await createDrafts(`judy@${DOMAIN}`, [
      { fields: { side: 'SELL', quantity: 5, symbol: 'TSLA', orderType: 'MARKET', assetClass: 'EQUITY' }, rawSymbol: 'TSLA' },
    ]);
    expect((await c.call('GET', '/api/drafts')).json['drafts']).toEqual([]);
  });

  it('refuses state-changing requests from a foreign origin (CSRF)', async () => {
    const r = await new Client().call('POST', '/api/auth/mfa', { code: '123456' }, { Origin: 'https://evil.example' });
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
    for (let i = 0; i < 3; i++) statuses.push((await c.call('GET', '/api/auth/google/start')).status);
    expect(statuses).toContain(429);
  });

  it('never stores tokens, secrets or codes in the audit log', async () => {
    const { secret, backupCodes } = await enroll('kim');
    const audit = JSON.stringify(await store.auditRows());
    expect(audit).not.toContain(secret);
    for (const b of backupCodes) expect(audit).not.toContain(b);
    expect(audit).not.toMatch(/eyJ[\w-]+\.eyJ/); // no JWTs
    expect(audit).not.toContain('sub-kim');
  });

  it('without Google configured, sign-in reports unavailable instead of failing open', async () => {
    const saved = process.env['GOOGLE_CLIENT_ID'];
    delete process.env['GOOGLE_CLIENT_ID'];
    try {
      expect((await new Client().call('GET', '/api/auth/google/start')).location).toBe('/?signin_error=unavailable');
    } finally {
      process.env['GOOGLE_CLIENT_ID'] = saved;
    }
  });
});

describe('admin (step-up required for every change)', () => {
  it('non-admins get 403', async () => {
    const { c } = await enroll('user1');
    expect((await c.call('GET', '/api/admin/users')).status).toBe(403);
    expect((await c.call('POST', '/api/admin/users', { email: `x@${DOMAIN}`, code: '123456' })).status).toBe(403);
  });

  it('adding a user needs a fresh authenticator code; a replayed code is refused', async () => {
    const t0 = Math.floor(Date.now() / 30_000) * 30_000 + 10_000;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(t0);
    try {
      const { c, secret } = await enroll('boss', true);
      expect((await c.call('GET', '/api/admin/users')).json['users']).toEqual([expect.objectContaining({ email: `boss@${DOMAIN}`, isAdmin: true, enrolled: true })]);
      expect((await c.call('POST', '/api/admin/users', { email: `new@${DOMAIN}` })).json['code']).toBe('INVALID_CODE');
      // The enrollment code's step is already used: refused.
      expect((await c.call('POST', '/api/admin/users', { email: `new@${DOMAIN}`, code: codeFor(secret) })).json['code']).toBe('INVALID_CODE');
      const added = await c.call('POST', '/api/admin/users', { email: `New@${DOMAIN}`, code: codeFor(secret, 1) });
      expect(added.status).toBe(201);
      expect((added.json['users'] as { email: string }[]).map((u) => u.email)).toContain(`new@${DOMAIN}`);
      clock.mockReturnValue(t0 + 30_000); // next 30 s window: a new code exists
      expect((await c.call('POST', '/api/admin/users', { email: 'outsider@gmail.com', code: codeFor(secret, 1) })).status).toBe(400);
    } finally {
      clock.mockRestore();
    }
  });

  it('resetting an authenticator signs that person out and makes them enroll again', async () => {
    const t0 = Math.floor(Date.now() / 30_000) * 30_000 + 10_000;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(t0);
    try {
      const { c: admin, secret } = await enroll('boss2', true);
      const { c: victim } = await enroll('lostphone');
      expect((await victim.call('GET', '/api/drafts')).status).toBe(200);
      const r = await admin.call('POST', `/api/admin/users/lostphone@${DOMAIN}/reset-mfa`, { code: codeFor(secret, 1) });
      expect(r.status).toBe(200);
      expect((await victim.call('GET', '/api/drafts')).status).toBe(401);
      await googleLeg(victim, person('lostphone'));
      expect((await victim.call('GET', '/api/auth/pending')).json['next']).toBe('enroll');
      expect(await events()).toContain('AUTH_MFA_RESET');
    } finally {
      clock.mockRestore();
    }
  });

  it('disabling a user ends their sessions and blocks Google sign-in', async () => {
    const t0 = Math.floor(Date.now() / 30_000) * 30_000 + 10_000;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(t0);
    try {
      const { c: admin, secret } = await enroll('boss3', true);
      const { c: leaver } = await enroll('leaver');
      await admin.call('POST', `/api/admin/users/leaver@${DOMAIN}/disable`, { code: codeFor(secret, 1), disabled: true });
      expect((await leaver.call('GET', '/api/drafts')).status).toBe(401);
      expect(await googleLeg(new Client(), person('leaver'))).toBe('/?signin_error=not_allowed');
    } finally {
      clock.mockRestore();
    }
  });
});
