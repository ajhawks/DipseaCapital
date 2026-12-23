/**
 * Docs-shaped local stand-in for the Silexx REST gateway (S5.2a). Follows the
 * "Cboe Silexx API User Docs [25.4]" shapes: login → one-hour token, CreateOrder,
 * ListOrders, gRPC-gateway-style errors, 200 calls/min per service. Listens on
 * 127.0.0.1 only. Paths the PDF doesn't give are the same assumptions as
 * `src/services/handoff/silexx/contract.ts`.
 *
 * It behaves like Silexx would, including the dangerous parts: a CreateOrder with
 * a route other than STAGE, or with parent_ord_id, is recorded as routed. The
 * adapter's guards must make sure that never happens; tests check the log.
 *
 * Usage (needs no credentials beyond the stub's own):
 *   npm run silexx:api-stub --workspace=server        # 127.0.0.1:4011, mode "ok"
 *   STUB_MODE=timeout npm run silexx:api-stub --workspace=server
 *   curl -XPOST 127.0.0.1:4011/__stub/mode -d '{"mode":"lookup-routed"}'
 * Then in .env:
 *   SILEXX_MODE=stub  SILEXX_HOST=127.0.0.1:4011  SILEXX_USERNAME=stub-user
 *   SILEXX_PASSWORD=stub-pass  SILEXX_ACCOUNT_ID=1232
 *
 * Modes:
 *   ok                     accept; ListOrders shows the staged order
 *   reject                 CreateOrder → 400 (nothing created)
 *   timeout                create the order, then never answer
 *   timeout-before-create  never answer, create nothing
 *   5xx                    create the order, then 503
 *   malformed              create the order, then an unreadable 200
 *   missing-id             create the order, then 200 {}
 *   expired-token          every token issued so far expires now (then like ok)
 *   rate-limit             every Orders call → 429
 *   lookup-mismatch        accept; ListOrders shows a different qty
 *   lookup-routed          accept; ListOrders shows the order routed to CBOE
 *   lookup-error           accept; ListOrders → 500
 */
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export const API_STUB_MODES = [
  'ok', 'reject', 'timeout', 'timeout-before-create', '5xx', 'malformed', 'missing-id',
  'expired-token', 'rate-limit', 'lookup-mismatch', 'lookup-routed', 'lookup-error',
] as const;
export type ApiStubMode = (typeof API_STUB_MODES)[number];

export interface ApiStubOptions {
  port?: number;
  username?: string;
  password?: string;
  accountId?: number;
  /** Token lifetime; the documented value is one hour. */
  tokenTtlMs?: number;
  rateLimitPerMinute?: number;
  mode?: ApiStubMode;
  log?: (line: string) => void;
}

export interface RecordedRequest {
  method: string;
  path: string;
  headers: Record<string, string | undefined>;
  /** Parsed JSON body (or the raw text when it wasn't JSON). */
  body: unknown;
}

export interface StubOrder {
  [k: string]: unknown;
  cur_ord_id: string;
  id: string;
  perm_ord_id: string;
  account_id: number;
  route: string;
  status: string;
  cum_qty: number;
}

export interface ApiStub {
  /** Base URL including /api/v1. */
  url: string;
  /** host:port, as SILEXX_HOST expects it. */
  host: string;
  port: number;
  requests: RecordedRequest[];
  orders: StubOrder[];
  mode(): ApiStubMode;
  setMode(m: ApiStubMode): void;
  expireAllTokens(): void;
  close(): Promise<void>;
}

const LOGIN_FIELDS = ['application_name', 'application_version', 'domain', 'password', 'username'];
const ORDER_FIELDS = new Set([
  'account_id', 'ord_type', 'position_effect', 'price', 'aux_price', 'price_type', 'qty', 'route', 'side', 'symbol', 'tif',
  'parent_ord_id', 'clearing_info',
]);
const ENUMS: Record<string, string[]> = {
  ord_type: ['ORD_TYPE_MARKET', 'ORD_TYPE_LIMIT', 'ORD_TYPE_STOP', 'ORD_TYPE_STOP_LIMIT'],
  side: ['SIDE_BUY', 'SIDE_SELL', 'SIDE_SELL_SHORT'],
  tif: ['TIF_DAY', 'TIF_GTC', 'TIF_IOC', 'TIF_FOK'],
  position_effect: ['POSITION_EFFECT_OPEN', 'POSITION_EFFECT_AUTO'],
  price_type: ['PRICE_TYPE_PER_UNIT'],
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export async function startSilexxApiStub(opts: ApiStubOptions = {}): Promise<ApiStub> {
  const username = opts.username ?? 'stub-user';
  const password = opts.password ?? 'stub-pass';
  const accountId = opts.accountId ?? 1232;
  const ttl = opts.tokenTtlMs ?? 60 * 60_000;
  const limit = opts.rateLimitPerMinute ?? 200;
  const log = opts.log ?? (() => {});
  let mode: ApiStubMode = opts.mode ?? 'ok';
  const tokens = new Map<string, number>(); // token → expiresAt
  const calls = new Map<string, number[]>(); // service → timestamps
  const requests: RecordedRequest[] = [];
  const orders: StubOrder[] = [];
  let seq = 0;

  const setMode = (m: ApiStubMode) => {
    mode = m;
    if (m === 'expired-token') for (const t of tokens.keys()) tokens.set(t, 0);
    log(`[silexx-api-stub] mode -> ${m}`);
  };

  const rateLimited = (service: string): boolean => {
    const now = Date.now();
    const recent = (calls.get(service) ?? []).filter((t) => now - t < 60_000);
    recent.push(now);
    calls.set(service, recent);
    return recent.length > limit;
  };

  const viewOf = (o: StubOrder): StubOrder => {
    if (mode === 'lookup-mismatch') return { ...o, qty: (o['qty'] as number) + 1 };
    if (mode === 'lookup-routed') return { ...o, route: 'CBOE', status: 'ORD_STATUS_NEW' };
    return o;
  };

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      const err = (status: number, code: number, message: string) => send(status, { code, message, details: [] });
      const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      let body: unknown = raw;
      try {
        body = raw === '' ? undefined : JSON.parse(raw);
      } catch {
        // keep raw text
      }

      // Stub control (not part of the Silexx API).
      if (path === '/__stub/mode' && req.method === 'POST') {
        const next = isObject(body) ? body['mode'] : undefined;
        if (typeof next !== 'string' || !(API_STUB_MODES as readonly string[]).includes(next)) return err(400, 3, 'unknown mode');
        setMode(next as ApiStubMode);
        return send(200, { mode });
      }

      requests.push({
        method: req.method ?? '',
        path,
        headers: { authorization: req.headers['authorization'], 'content-type': req.headers['content-type'] },
        body,
      });
      if (req.method !== 'POST') return err(404, 5, 'not found');

      if (path === '/api/v1/application/login') {
        if (rateLimited('Application')) return err(429, 8, 'rate limit exceeded');
        if (!isObject(body) || Object.keys(body).sort().join() !== [...LOGIN_FIELDS].sort().join() || body['domain'] !== 'silexx') {
          return err(400, 3, 'invalid login request');
        }
        if (body['username'] !== username || body['password'] !== password) return err(401, 16, 'invalid credentials');
        const token = randomBytes(16).toString('hex');
        tokens.set(token, Date.now() + ttl);
        return send(200, { token, id: 720 });
      }

      if (path !== '/api/v1/orders/create' && path !== '/api/v1/orders/list') return err(404, 5, 'not found');
      if (mode === 'rate-limit' || rateLimited('Orders')) return err(429, 8, 'rate limit exceeded');
      const auth = /^Bearer (.+)$/.exec(req.headers['authorization'] ?? '')?.[1];
      const exp = auth ? tokens.get(auth) : undefined;
      if (exp === undefined || exp <= Date.now()) return err(401, 16, 'token expired or invalid');

      if (path === '/api/v1/orders/list') {
        if (mode === 'lookup-error') return err(500, 13, 'internal error');
        const ids = isObject(body) && Array.isArray(body['account_ids']) ? body['account_ids'] : undefined;
        if (!ids) return err(400, 3, 'account_ids required');
        return send(200, { orders: orders.filter((o) => ids.includes(o.account_id)).map(viewOf) });
      }

      // CreateOrder
      if (mode === 'timeout-before-create') return; // never answer
      if (mode === 'reject') return err(400, 3, 'order rejected by risk check');
      if (!isObject(body)) return err(400, 3, 'invalid order');
      for (const k of Object.keys(body)) if (!ORDER_FIELDS.has(k)) return err(400, 3, `unknown field ${k}`);
      for (const [k, allowed] of Object.entries(ENUMS)) {
        if (body[k] !== undefined && !allowed.includes(body[k] as string)) return err(400, 3, `invalid ${k}`);
      }
      if (body['account_id'] !== accountId) return err(403, 7, 'account not permissioned');
      if (!Number.isInteger(body['qty']) || typeof body['route'] !== 'string' || !isObject(body['symbol'])) {
        return err(400, 3, 'invalid order');
      }
      seq += 1;
      const id = `5024233${String(seq).padStart(5, '0')}`;
      const staged = body['route'] === 'STAGE' && body['parent_ord_id'] === undefined;
      const order: StubOrder = {
        ...body,
        cur_ord_id: id,
        id,
        perm_ord_id: id,
        account_id: accountId,
        route: body['route'] as string,
        status: staged ? 'ORD_STATUS_STAGED' : 'ORD_STATUS_NEW',
        cum_qty: 0,
      };
      orders.push(order);
      log(`[silexx-api-stub] ${id} <- ${String(body['side'])} ${String(body['qty'])} route=${order.route} (mode ${mode})`);

      switch (mode) {
        case 'timeout':
          return; // created, but never answer
        case '5xx':
          return err(503, 14, 'unavailable');
        case 'malformed':
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end('{"cur_ord_id": ');
        case 'missing-id':
          return send(200, {});
        default:
          return send(200, { cur_ord_id: id });
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/api/v1`,
    host: `127.0.0.1:${port}`,
    port,
    requests,
    orders,
    mode: () => mode,
    setMode,
    expireAllTokens: () => {
      for (const t of tokens.keys()) tokens.set(t, 0);
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

// Run directly: `tsx scripts/silexx-api-stub.ts`. (No import.meta/top-level await: Jest imports this file.)
if (/silexx-api-stub\.ts$/.test(process.argv[1] ?? '')) {
  void startSilexxApiStub({
    port: Number(process.env['STUB_PORT'] ?? 4011),
    ...(process.env['STUB_USERNAME'] ? { username: process.env['STUB_USERNAME'] } : {}),
    ...(process.env['STUB_PASSWORD'] ? { password: process.env['STUB_PASSWORD'] } : {}),
    ...(process.env['STUB_ACCOUNT_ID'] ? { accountId: Number(process.env['STUB_ACCOUNT_ID']) } : {}),
    mode: (process.env['STUB_MODE'] as ApiStubMode | undefined) ?? 'ok',
    // eslint-disable-next-line no-console
    log: (l) => console.log(l),
  }).then((stub) => {
    // eslint-disable-next-line no-console
    console.log(`[silexx-api-stub] listening on ${stub.url} (mode ${stub.mode()})`);
  });
}
