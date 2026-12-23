/**
 * S5.2a contract tests: every request the adapter puts on the wire, across all
 * order types and stub modes, uses only the field names and enum values from
 * the Silexx docs (see silexx/contract.ts for page references).
 */
import type { OrderFields } from '@silexx/shared';
import { API_STUB_MODES, startSilexxApiStub, type ApiStub, type RecordedRequest } from '../scripts/silexx-api-stub.js';
import {
  CREATE_ORDER_FIELDS,
  CREATE_ORDER_REQUIRED,
  LOGIN_FIELDS,
  ORD_TYPES,
  PATHS,
  POSITION_EFFECTS,
  PRICE_TYPES,
  REST_BASE_PATH,
  TIFS_DOCUMENTED,
} from '../src/services/handoff/silexx/contract.js';
import { resetKillSwitch, setAdapter, startHandoff } from '../src/services/handoff/handoffService.js';
import { MemoryStore, setStore } from '../src/services/store/store.js';
import { confirmedDraft, LIMIT, makeAdapter, MARKET, STOP, STOP_LIMIT, STUB_ACCOUNT, STUB_PASS, STUB_USER } from './silexxFixtures.js';

let stub: ApiStub;
const all: RecordedRequest[] = [];

beforeAll(async () => {
  stub = await startSilexxApiStub();
  const orders: OrderFields[] = [LIMIT, MARKET, STOP, STOP_LIMIT];
  let n = 0;
  // Every order type in every stub mode, each through a fresh adapter (so each logs in).
  for (const mode of API_STUB_MODES) {
    for (const f of orders) {
      setStore(new MemoryStore());
      stub.setMode('ok');
      const { adapter } = makeAdapter(stub);
      setAdapter(adapter);
      n += 1;
      const c = await confirmedDraft(`trader-${n}`, f);
      stub.setMode(mode);
      await startHandoff(`trader-${n}`, c.id, c.version);
      await resetKillSwitch('test', 'contract run');
    }
  }
  all.push(...stub.requests);
}, 60_000);

afterAll(async () => {
  setAdapter(undefined);
  await stub.close();
});

const byPath = (p: string) => all.filter((r) => r.path === `${REST_BASE_PATH}${p}`);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

it('exercised every endpoint', () => {
  expect(byPath(PATHS.login).length).toBeGreaterThan(0);
  expect(byPath(PATHS.createOrder).length).toBeGreaterThan(0);
  expect(byPath(PATHS.listOrders).length).toBeGreaterThan(0);
});

it('only documented (or listed-as-assumed) endpoints, always POST with JSON, under /api/v1', () => {
  const allowed = Object.values(PATHS).map((p) => `${REST_BASE_PATH}${p}`);
  for (const r of all) {
    expect(allowed).toContain(r.path);
    expect(r.method).toBe('POST');
    expect(r.headers['content-type']).toBe('application/json');
  }
});

it('login: exactly the p10 body, domain "silexx", no token sent', () => {
  for (const r of byPath(PATHS.login)) {
    expect(isObject(r.body)).toBe(true);
    expect(Object.keys(r.body as object).sort()).toEqual([...LOGIN_FIELDS].sort());
    expect(r.body).toMatchObject({ domain: 'silexx', username: STUB_USER, password: STUB_PASS });
    expect(r.headers.authorization).toBeUndefined();
  }
});

it('every authenticated call carries a bearer token', () => {
  for (const r of [...byPath(PATHS.createOrder), ...byPath(PATHS.listOrders)]) {
    expect(r.headers.authorization).toMatch(/^Bearer [0-9a-f]{32}$/);
  }
});

it('CreateOrder: documented field names, enums and shapes only; route STAGE; never MANUAL or parent_ord_id', () => {
  const creates = byPath(PATHS.createOrder);
  expect(creates.length).toBeGreaterThanOrEqual(4 * 8); // modes that reach CreateOrder × order types
  for (const r of creates) {
    const b = r.body as Record<string, unknown>;
    for (const k of Object.keys(b)) expect(CREATE_ORDER_FIELDS).toContain(k);
    for (const k of CREATE_ORDER_REQUIRED) expect(b).toHaveProperty(k);
    expect(b['route']).toBe('STAGE');
    expect(b).not.toHaveProperty('parent_ord_id');
    expect(JSON.stringify(b)).not.toMatch(/MANUAL|SELL_SHORT/);
    expect(ORD_TYPES).toContain(b['ord_type']);
    expect(['SIDE_BUY', 'SIDE_SELL']).toContain(b['side']);
    expect(TIFS_DOCUMENTED).toContain(b['tif']);
    expect(POSITION_EFFECTS).toContain(b['position_effect']);
    expect(PRICE_TYPES).toContain(b['price_type']);
    expect(b['account_id']).toBe(STUB_ACCOUNT);
    expect(Number.isSafeInteger(b['qty'])).toBe(true);
    expect(b['symbol']).toEqual({ value: expect.stringMatching(/^[A-Z]+$/) });
    for (const p of ['price', 'aux_price']) {
      if (b[p] !== undefined) expect(b[p]).toEqual({ value: expect.any(Number) });
    }
  }
});

it('CreateOrder prices follow the order type', () => {
  for (const r of byPath(PATHS.createOrder)) {
    const b = r.body as Record<string, unknown>;
    const t = b['ord_type'];
    expect(b['price'] !== undefined).toBe(t === 'ORD_TYPE_LIMIT' || t === 'ORD_TYPE_STOP_LIMIT');
    expect(b['aux_price'] !== undefined).toBe(t === 'ORD_TYPE_STOP' || t === 'ORD_TYPE_STOP_LIMIT');
  }
});

it('ListOrders: filtered to the configured account only', () => {
  for (const r of byPath(PATHS.listOrders)) expect(r.body).toEqual({ account_ids: [STUB_ACCOUNT] });
});

it('nothing the stub holds was ever routed', () => {
  expect(stub.orders.length).toBeGreaterThan(0);
  for (const o of stub.orders) {
    expect(o.route).toBe('STAGE');
    expect(o.status).toBe('ORD_STATUS_STAGED');
    expect(o['parent_ord_id']).toBeUndefined();
  }
});
