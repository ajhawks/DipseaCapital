/**
 * S5.2a: Silexx credentials (username, password, account ID, host) and the
 * session token never appear in logs, in anything returned to the client, or in
 * the audit log. Uses the real environment wiring in stub mode.
 */
import { jest } from '@jest/globals';
import { startSilexxApiStub, type ApiStub } from '../scripts/silexx-api-stub.js';
import {
  blockedReason,
  getAvailability,
  reconcile,
  resetKillSwitch,
  setAdapter,
  startHandoff,
} from '../src/services/handoff/handoffService.js';
import { loadSilexxConfig } from '../src/services/handoff/silexx/config.js';
import { resetSilexxRuntime, silexxRuntime, silexxStartupSummary } from '../src/services/handoff/silexx/index.js';
import type { Store } from '../src/services/store/store.js';
import { closeStores, freshStore } from './helpers/store.js';
import { confirmedDraft, LIMIT } from './silexxFixtures.js';

const USER = 'zq-secret-user-7781';
const PASS = 'zq-secret-pass-7781';
const ACCOUNT = 918273645;
const SAVED = { ...process.env };

let stub: ApiStub;
let store: Store;
const seen: string[] = [];
const logged: string[] = [];

beforeAll(async () => {
  stub = await startSilexxApiStub({ username: USER, password: PASS, accountId: ACCOUNT });
  Object.assign(process.env, {
    SILEXX_MODE: 'stub',
    SILEXX_HOST: stub.host,
    SILEXX_USERNAME: USER,
    SILEXX_PASSWORD: PASS,
    SILEXX_ACCOUNT_ID: String(ACCOUNT),
    SILEXX_TIMEOUT_MS: '300',
  });
  resetSilexxRuntime();
  setAdapter(undefined); // the adapter comes from the environment, as in production
  store = await freshStore();
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    jest.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
  }
});

afterAll(async () => {
  await closeStores();
  jest.restoreAllMocks();
  process.env = SAVED;
  resetSilexxRuntime();
  await stub.close();
});

/** Every value that must never escape. Tokens are taken from what the stub actually issued. */
function secrets(): string[] {
  const tokens = stub.requests.map((r) => /^Bearer (.+)$/.exec(r.headers.authorization ?? '')?.[1]).filter((t): t is string => !!t);
  expect(tokens.length).toBeGreaterThan(0);
  return [USER, PASS, String(ACCOUNT), stub.host, ...new Set(tokens)];
}

it('the environment wiring builds a stub-mode adapter', async () => {
  expect(silexxRuntime(blockedReason)).toMatchObject({ mode: 'stub' });
  const a = await getAvailability();
  expect(a).toEqual({ enabled: true, silexxMode: 'stub' });
  seen.push(JSON.stringify(a), JSON.stringify(silexxStartupSummary(blockedReason)));
});

it('handoffs in every outcome leak nothing into responses, audit or logs', async () => {
  let n = 0;
  for (const mode of ['ok', 'reject', 'timeout', 'timeout-before-create', '5xx', 'lookup-mismatch', 'lookup-routed', 'expired-token'] as const) {
    n += 1;
    const user = `t${n}`;
    stub.setMode('ok');
    const c = await confirmedDraft(user, { ...LIMIT, quantity: 100 + n });
    stub.setMode(mode);
    try {
      const d = await startHandoff(user, c.id, c.version);
      seen.push(JSON.stringify(d));
      if (d.handoff.state === 'uncertain' || d.handoff.state === 'populated_unverified') {
        seen.push(JSON.stringify(await reconcile(user, d.id).catch((e: Error) => ({ error: e.message }))));
      }
    } catch (e) {
      seen.push((e as Error).message);
    }
    await resetKillSwitch('admin', 'test');
  }
  seen.push(JSON.stringify(await store.auditRows()));
  seen.push(JSON.stringify(await getAvailability()));

  const haystack = [...seen, ...logged].join('\n');
  for (const s of secrets()) expect(haystack).not.toContain(s);
  // Sanity: the audit log did record the handoffs.
  expect((await store.auditRows()).filter((r) => r.event === 'HANDOFF_OUTCOME').length).toBeGreaterThanOrEqual(8);
});

it('config errors name the missing variables, never the values that were set', () => {
  const env = { SILEXX_MODE: 'stub', SILEXX_USERNAME: USER, SILEXX_PASSWORD: PASS, SILEXX_HOST: 'gw-api-ch-cboe.silexx.com' };
  for (const e of [env, { ...env, SILEXX_ACCOUNT_ID: String(ACCOUNT) }, { ...env, SILEXX_ACCOUNT_ID: 'abc' }]) {
    let msg = '';
    try {
      loadSilexxConfig(e);
    } catch (err) {
      msg = (err as Error).message;
    }
    expect(msg).not.toBe('');
    for (const s of [USER, PASS, String(ACCOUNT), 'gw-api-ch-cboe', 'abc']) expect(msg).not.toContain(s);
  }
});

it('a refused configuration disables handoff with a clear, secret-free reason', async () => {
  process.env['SILEXX_PASSWORD'] = '';
  resetSilexxRuntime();
  const a = await getAvailability();
  expect(a).toMatchObject({ enabled: false, silexxMode: 'off' });
  expect(a.reason).toMatch(/refused to start: SILEXX_MODE=stub needs credentials; missing: SILEXX_PASSWORD/);
  const summary = JSON.stringify(silexxStartupSummary(blockedReason));
  expect(summary).toMatch(/silexx_adapter_refused/);
  for (const s of [USER, String(ACCOUNT), stub.host]) {
    expect(a.reason).not.toContain(s);
    expect(summary).not.toContain(s);
  }
  process.env['SILEXX_PASSWORD'] = PASS;
  resetSilexxRuntime();
});
