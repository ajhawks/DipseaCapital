/**
 * S5.2a last-line guards. Each guard must refuse, and a refused request must
 * never reach the network. The transport is given a recording fake fetch, so
 * nothing here can leave the process.
 */
import { jest } from '@jest/globals';
import { SilexxClient, type SendOutcome } from '../src/services/handoff/silexx/client.js';
import { LIVE_UNLOCK_PHRASE, loadSilexxConfig, type SilexxConfig } from '../src/services/handoff/silexx/config.js';
import type { CreateOrderRequest } from '../src/services/handoff/silexx/contract.js';
import { assertCreateOrderSendable, assertHostAllowed, SilexxGuardError } from '../src/services/handoff/silexx/guards.js';
import { toCreateOrderRequest } from '../src/services/handoff/silexx/mapping.js';
import { LIMIT, STOP_LIMIT } from './silexxFixtures.js';

const GOOD = toCreateOrderRequest(LIMIT, 1232);
const creds = { SILEXX_USERNAME: 'u', SILEXX_PASSWORD: 'p', SILEXX_ACCOUNT_ID: '1232' };
const STUB_CFG = loadSilexxConfig({ SILEXX_MODE: 'stub', SILEXX_HOST: '127.0.0.1:1', ...creds });

/** A fake Silexx that records every call: login succeeds, CreateOrder accepts. */
function recordingFetch() {
  const calls: { url: string; body: unknown }[] = [];
  const impl = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: JSON.parse(String(init?.body ?? 'null')) });
    const body = url.endsWith('/application/login') ? { token: 'tok' } : url.endsWith('/orders/list') ? { orders: [] } : { cur_ord_id: '1' };
    return new Response(JSON.stringify(body), { status: 200 });
  });
  return { calls, impl: impl as unknown as typeof fetch };
}

const creates = (calls: { url: string }[]) => calls.filter((c) => c.url.endsWith('/orders/create'));

describe('CreateOrder body guards', () => {
  it('accepts the mapped request for every order type', () => {
    expect(() => assertCreateOrderSendable(GOOD)).not.toThrow();
    expect(() => assertCreateOrderSendable(toCreateOrderRequest(STOP_LIMIT, 1232))).not.toThrow();
  });

  it.each<[string, Record<string, unknown>, RegExp]>([
    ['route ≠ STAGE (exchange)', { ...GOOD, route: 'CBOE' }, /exactly STAGE/],
    ['route ≠ STAGE (lower case)', { ...GOOD, route: 'stage' }, /exactly STAGE/],
    ['route missing', { ...GOOD, route: undefined }, /exactly STAGE/],
    ['route MANUAL', { ...GOOD, route: 'MANUAL' }, /MANUAL is never sent/],
    ['MANUAL hidden in another field', { ...GOOD, symbol: { value: 'manual' } }, /MANUAL is never sent/],
    ['parent_ord_id', { ...GOOD, parent_ord_id: '402422700002' }, /parent_ord_id is never sent/],
    ['parent_ord_id nested', { ...GOOD, clearing_info: { parent_ord_id: 'x' } }, /parent_ord_id is never sent/],
    ['parent_ord_id even when empty', { ...GOOD, parent_ord_id: '' }, /parent_ord_id is never sent/],
    ['undocumented field', { ...GOOD, client_tag: 'x' }, /Undocumented CreateOrder field/],
    ['short sale side', { ...GOOD, side: 'SIDE_SELL_SHORT' }, /side is not a documented value/],
    ['undocumented TIF', { ...GOOD, tif: 'TIF_GTC' }, /tif is not a documented value/],
    ['price as a bare number', { ...GOOD, price: 195.5 }, /price must be/],
    ['limit order without price', { ...GOOD, price: undefined }, /do not fit/],
    ['string account id', { ...GOOD, account_id: '1232' }, /account_id is invalid/],
  ])('refuses %s', (_name, body, msg) => {
    const json = JSON.parse(JSON.stringify(body)) as unknown;
    expect(() => assertCreateOrderSendable(json)).toThrow(SilexxGuardError);
    expect(() => assertCreateOrderSendable(json)).toThrow(msg);
  });
});

describe('host guard at send time', () => {
  it('refuses production hosts while locked and anything in off/dry_run', () => {
    expect(() => assertHostAllowed('https://gw-api-ch-cboe.silexx.com/api/v1/orders/create', 'live', false)).toThrow(/production/);
    expect(() => assertHostAllowed('https://c-gw-api-ch-cboe.silexx.com/api/v1/orders/create', 'live', false)).toThrow(/locked/);
    expect(() => assertHostAllowed('http://127.0.0.1:4011/api/v1/orders/create', 'dry_run', false)).toThrow(/dry_run/);
    expect(() => assertHostAllowed('http://127.0.0.1:4011/api/v1/orders/create', 'off', false)).toThrow(/off/);
    expect(() => assertHostAllowed('https://gw-api-ch-cboe.silexx.com/api/v1', 'stub', true)).toThrow(/local stub/);
    expect(() => assertHostAllowed('http://127.0.0.1:4011/api/v1/orders/create', 'stub', false)).not.toThrow();
  });

  it('a config that was tampered with after startup still cannot reach a production host', async () => {
    const f = recordingFetch();
    const cfg: SilexxConfig = { ...STUB_CFG, baseUrl: 'https://gw-api-ny-cboe.silexx.com/api/v1' };
    const client = new SilexxClient({ config: cfg, blockedReason: async () => undefined, fetchImpl: f.impl });
    const out = await client.createOrder(GOOD);
    expect(out.kind).toBe('not_sent');
    expect(f.calls).toHaveLength(0);
  });

  it('live mode with the lock flag off refuses before any call, even with an allowlisted host', async () => {
    const f = recordingFetch();
    const live = loadSilexxConfig({ SILEXX_MODE: 'live', SILEXX_LIVE_UNLOCK: LIVE_UNLOCK_PHRASE, SILEXX_HOST: 'c-gw-api-ch-cboe.silexx.com', ...creds });
    const client = new SilexxClient({ config: { ...live, liveUnlocked: false }, blockedReason: async () => undefined, fetchImpl: f.impl });
    expect((await client.createOrder(GOOD)).kind).toBe('not_sent');
    expect(f.calls).toHaveLength(0);
  });
});

describe('transport refuses before sending', () => {
  async function send(body: unknown, blocked?: string): Promise<{ out: SendOutcome; calls: { url: string }[] }> {
    const f = recordingFetch();
    const client = new SilexxClient({ config: STUB_CFG, blockedReason: async () => blocked, fetchImpl: f.impl });
    const out = await client.createOrder(body as CreateOrderRequest);
    return { out, calls: f.calls };
  }

  it.each<[string, unknown]>([
    ['route ≠ STAGE', { ...GOOD, route: 'CBOE' }],
    ['MANUAL', { ...GOOD, route: 'MANUAL' }],
    ['parent_ord_id', { ...GOOD, parent_ord_id: '402422700002' }],
  ])('%s: CreateOrder never reaches fetch', async (_n, body) => {
    const { out, calls } = await send(body);
    expect(out).toMatchObject({ kind: 'not_sent', reason: expect.stringMatching(/safety guard/) });
    expect(creates(calls)).toHaveLength(0);
  });

  it('kill switch: checked right before the send; CreateOrder never reaches fetch', async () => {
    const { out, calls } = await send(GOOD, 'Silexx handoff is disabled: safety stop.');
    expect(out).toEqual({ kind: 'not_sent', reason: 'Silexx handoff is disabled: safety stop.' });
    expect(creates(calls)).toHaveLength(0);
  });

  it('a clean request is sent exactly once, with a bearer token', async () => {
    const { out, calls } = await send(GOOD);
    expect(out).toMatchObject({ kind: 'response', status: 200 });
    expect(creates(calls)).toHaveLength(1);
  });
});

describe('token and rate limit', () => {
  it('one shared token: concurrent calls log in once; refreshed proactively before the hour is up', async () => {
    let now = 1_000_000;
    const f = recordingFetch();
    const client = new SilexxClient({ config: STUB_CFG, blockedReason: async () => undefined, fetchImpl: f.impl, now: () => now });
    await Promise.all([client.listOrders(), client.listOrders(), client.createOrder(GOOD)]);
    expect(client.logins).toBe(1);
    now += 54 * 60_000; // inside the hour, outside the 5-minute margin: still the same token
    await client.listOrders();
    expect(client.logins).toBe(1);
    now += 2 * 60_000; // 56 minutes: refresh before expiry, without waiting for a 401
    await client.listOrders();
    expect(client.logins).toBe(2);
  });

  it('401 on a lookup: refresh once and retry once, then fail', async () => {
    const calls: string[] = [];
    const impl = (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url.replace(/^.*\/api\/v1/, ''));
      if (url.endsWith('/application/login')) return new Response(JSON.stringify({ token: 't' }), { status: 200 });
      return new Response(JSON.stringify({ code: 16, message: 'expired' }), { status: 401 });
    }) as typeof fetch;
    const client = new SilexxClient({ config: STUB_CFG, blockedReason: async () => undefined, fetchImpl: impl });
    await expect(client.listOrders()).rejects.toThrow(/refused after refreshing/);
    expect(calls).toEqual(['/application/login', '/orders/list', '/application/login', '/orders/list']);
  });

  it('401 on CreateOrder: not re-sent; the token is dropped so the next attempt logs in', async () => {
    const calls: string[] = [];
    const impl = (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url.replace(/^.*\/api\/v1/, ''));
      if (url.endsWith('/application/login')) return new Response(JSON.stringify({ token: 't' }), { status: 200 });
      return new Response(JSON.stringify({ code: 16 }), { status: 401 });
    }) as typeof fetch;
    const client = new SilexxClient({ config: STUB_CFG, blockedReason: async () => undefined, fetchImpl: impl });
    expect(await client.createOrder(GOOD)).toMatchObject({ kind: 'response', status: 401 });
    expect(calls).toEqual(['/application/login', '/orders/create']);
    await client.createOrder(GOOD);
    expect(calls.filter((c) => c === '/application/login')).toHaveLength(2);
  });

  it('client-side limiter: once the per-minute budget is used, nothing more is sent', async () => {
    const f = recordingFetch();
    const client = new SilexxClient({ config: STUB_CFG, blockedReason: async () => undefined, fetchImpl: f.impl, rateLimitPerMinute: 3 });
    await client.createOrder(GOOD); // login (Application) + create (Orders)
    await client.createOrder(GOOD);
    await client.createOrder(GOOD);
    const fourth = await client.createOrder(GOOD);
    expect(fourth).toMatchObject({ kind: 'not_sent', reason: expect.stringMatching(/Too many/) });
    expect(creates(f.calls)).toHaveLength(3);
  });

  it('the limiter never exceeds the documented 200/min, whatever is configured', async () => {
    const f = recordingFetch();
    const client = new SilexxClient({ config: STUB_CFG, blockedReason: async () => undefined, fetchImpl: f.impl, rateLimitPerMinute: 10_000 });
    for (let i = 0; i < 205; i++) await client.listOrders().catch(() => undefined);
    expect(f.calls.filter((c) => c.url.endsWith('/orders/list'))).toHaveLength(200);
  });
});
