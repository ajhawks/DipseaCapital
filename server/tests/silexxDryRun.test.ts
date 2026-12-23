/**
 * S5.2a dry run: the exact CreateOrder is built and shown, and nothing leaves
 * the process. Every way out (fetch, http/https/tls/net sockets, DNS) is spied on.
 */
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { jest } from '@jest/globals';
import {
  getAvailability,
  previewSilexxRequest,
  setAdapter,
  startHandoff,
} from '../src/services/handoff/handoffService.js';
import { DRY_RUN_REASON, resetSilexxRuntime } from '../src/services/handoff/silexx/index.js';
import { MemoryStore, setStore } from '../src/services/store/store.js';
import { confirmedDraft, LIMIT, MARKET, STOP_LIMIT } from './silexxFixtures.js';

const SAVED = { ...process.env };
const ACCOUNT = '5550001';

type Spy = { mock: { calls: unknown[][] }; mockRestore: () => void; mockClear: () => void };
let spies: Record<string, Spy>;

beforeEach(() => {
  process.env['SILEXX_MODE'] = 'dry_run';
  process.env['SILEXX_ACCOUNT_ID'] = ACCOUNT;
  // Even with a host and credentials present, dry run must not build a client.
  process.env['SILEXX_HOST'] = '127.0.0.1:9';
  process.env['SILEXX_USERNAME'] = 'dry-user';
  process.env['SILEXX_PASSWORD'] = 'dry-pass';
  resetSilexxRuntime();
  setAdapter(undefined);
  setStore(new MemoryStore());
  spies = {
    fetch: jest.spyOn(globalThis, 'fetch') as unknown as Spy,
    httpRequest: jest.spyOn(http, 'request') as unknown as Spy,
    httpGet: jest.spyOn(http, 'get') as unknown as Spy,
    httpsRequest: jest.spyOn(https, 'request') as unknown as Spy,
    tlsConnect: jest.spyOn(tls, 'connect') as unknown as Spy,
    netConnect: jest.spyOn(net, 'connect') as unknown as Spy,
    socketConnect: jest.spyOn(net.Socket.prototype, 'connect') as unknown as Spy,
    dnsLookup: jest.spyOn(dns, 'lookup') as unknown as Spy,
  };
});

afterEach(() => {
  const used = Object.entries(spies).filter(([, s]) => s.mock.calls.length > 0).map(([k]) => k);
  for (const s of Object.values(spies)) s.mockRestore();
  // Checked after every test: dry run opened no socket and made no HTTP call.
  expect(used).toEqual([]);
});

afterAll(() => {
  process.env = SAVED;
  resetSilexxRuntime();
});

it('control: the spies do catch a real connection attempt (to a closed local port)', async () => {
  await fetch('http://127.0.0.1:9/').catch(() => undefined);
  await new Promise<void>((resolve) => {
    const req = http.request('http://127.0.0.1:9/');
    req.on('error', () => resolve());
    req.end();
  });
  expect(spies['fetch']?.mock.calls.length).toBe(1);
  expect(spies['httpRequest']?.mock.calls.length).toBe(1);
  expect(spies['socketConnect']?.mock.calls.length).toBeGreaterThan(0);
  for (const s of Object.values(spies)) s.mockClear();
});

it('availability says dry run; handoff is refused', async () => {
  expect(await getAvailability()).toEqual({ enabled: false, reason: DRY_RUN_REASON, silexxMode: 'dry_run' });
  const c = await confirmedDraft('alice', LIMIT);
  await expect(startHandoff('alice', c.id, c.version)).rejects.toMatchObject({ code: 'HANDOFF_DISABLED' });
});

it('shows the exact request: documented fields, route STAGE, account/host/token as placeholders', async () => {
  const c = await confirmedDraft('alice', STOP_LIMIT);
  const p = await previewSilexxRequest('alice', c.id);
  expect(p).toEqual({
    mode: 'dry_run',
    sent: false,
    draftId: c.id,
    version: c.version,
    method: 'POST',
    url: 'https://<SILEXX_HOST>/api/v1/orders/create',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer <token from /application/login>' },
    body: {
      account_id: '<SILEXX_ACCOUNT_ID>',
      ord_type: 'ORD_TYPE_STOP_LIMIT',
      position_effect: 'POSITION_EFFECT_AUTO',
      price: { value: 561.25 },
      aux_price: { value: 560 },
      price_type: 'PRICE_TYPE_PER_UNIT',
      qty: 25,
      route: 'STAGE',
      side: 'SIDE_BUY',
      symbol: { value: 'SPY' },
      tif: 'TIF_DAY',
    },
    redacted: ['host', 'token', 'account_id'],
    notes: [expect.stringMatching(/not sent/)],
  });
  const json = JSON.stringify(p);
  for (const secret of [ACCOUNT, 'dry-user', 'dry-pass', '127.0.0.1:9']) expect(json).not.toContain(secret);
});

it('says when time in force was defaulted to DAY', async () => {
  const c = await confirmedDraft('alice', MARKET);
  const p = await previewSilexxRequest('alice', c.id);
  expect(p.body).toMatchObject({ ord_type: 'ORD_TYPE_MARKET', tif: 'TIF_DAY' });
  expect(p.body).not.toHaveProperty('price');
  expect(p.notes.join(' ')).toMatch(/TIF_DAY/);
});

it('a draft the adapter would refuse shows the refusal, not a request', async () => {
  const c = await confirmedDraft('alice', { ...LIMIT, timeInForce: 'GTC' });
  const p = await previewSilexxRequest('alice', c.id);
  expect(p.body).toBeUndefined();
  expect(p.refusal).toMatch(/GTC is not confirmed/);
});

it('is only available in dry run mode', async () => {
  const c = await confirmedDraft('alice', LIMIT);
  process.env['SILEXX_MODE'] = 'off';
  resetSilexxRuntime();
  await expect(previewSilexxRequest('alice', c.id)).rejects.toMatchObject({ code: 'INVALID_STATE' });
});

it("another trader's draft is not found", async () => {
  const c = await confirmedDraft('alice', LIMIT);
  await expect(previewSilexxRequest('mallory', c.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
});
