import type { SilexxConfig } from './config.js';
import {
  LOGIN_DOMAIN,
  LOGIN_TOKEN_FIELD,
  PATHS,
  RATE_LIMIT_PER_MINUTE,
  SERVICE_OF_PATH,
  TOKEN_LIFETIME_MS,
  type CreateOrderRequest,
  type ListedOrder,
  type ListOrdersRequest,
  type LoginRequest,
} from './contract.js';
import { assertCreateOrderSendable, assertHostAllowed, SilexxGuardError } from './guards.js';
import { RollingWindowLimiter } from './rateLimiter.js';

/**
 * The only code that talks to Silexx (S5.2a). One instance per process holds
 * the one shared login token. Every request goes through `send()`, which runs
 * the host allowlist, the CreateOrder guards, the kill switch and the rate
 * limiter immediately before the network call. CreateOrder is sent at most once
 * per call: there is no idempotency key, so nothing here ever re-sends it.
 */

export type SendOutcome =
  /** Silexx answered. `body` is the parsed JSON, or undefined when unreadable. */
  | { kind: 'response'; status: number; body: unknown }
  /** Definitely not sent (guard, kill switch, rate limit, connection refused). */
  | { kind: 'not_sent'; reason: string }
  /** May have reached Silexx (timeout, reset after connecting). */
  | { kind: 'ambiguous'; reason: string };

export class SilexxRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SilexxRequestError';
  }
}

export interface SilexxClientOptions {
  /** A stub- or live-mode config (with baseUrl and credentials). */
  config: SilexxConfig;
  /** Returns a reason when handoff is disabled (kill switch). Checked right before every CreateOrder. */
  blockedReason: () => Promise<string | undefined>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Token lifetime; the documented value is one hour (p10). */
  tokenLifetimeMs?: number;
  /** Log in again this long before the token expires. */
  refreshMarginMs?: number;
  /** Calls per rolling minute per service; kept under the documented 200 for headroom. */
  rateLimitPerMinute?: number;
}

function isConnectionRefused(err: unknown): boolean {
  const code = (err as { cause?: { code?: string } } | undefined)?.cause?.code;
  return code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EAI_AGAIN';
}

export class SilexxClient {
  private readonly cfg: SilexxConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly lifetimeMs: number;
  private readonly marginMs: number;
  private readonly limiter: RollingWindowLimiter;
  private token: { value: string; expiresAt: number } | undefined;
  private loginInFlight: Promise<string> | undefined;
  /** Count of logins, for tests of the shared-token rule. */
  logins = 0;

  constructor(private readonly opts: SilexxClientOptions) {
    const { config } = opts;
    if ((config.mode !== 'stub' && config.mode !== 'live') || !config.baseUrl || !config.credentials) {
      throw new SilexxRequestError('The Silexx client needs a stub or live configuration.');
    }
    this.cfg = config;
    this.fetchImpl = opts.fetchImpl ?? ((...args) => fetch(...args));
    this.now = opts.now ?? Date.now;
    this.lifetimeMs = opts.tokenLifetimeMs ?? TOKEN_LIFETIME_MS;
    this.marginMs = opts.refreshMarginMs ?? 5 * 60_000;
    this.limiter = new RollingWindowLimiter(Math.min(opts.rateLimitPerMinute ?? 190, RATE_LIMIT_PER_MINUTE), 60_000, this.now);
  }

  get accountId(): number {
    return (this.cfg.credentials as NonNullable<SilexxConfig['credentials']>).accountId;
  }

  /** Drop the token, so the next call logs in again. */
  invalidateToken(): void {
    this.token = undefined;
  }

  /** The shared token, refreshed proactively before it expires. Concurrent callers share one login. */
  async getToken(): Promise<string> {
    if (this.token && this.now() < this.token.expiresAt - this.marginMs) return this.token.value;
    this.loginInFlight ??= this.login().finally(() => {
      this.loginInFlight = undefined;
    });
    return this.loginInFlight;
  }

  private async login(): Promise<string> {
    const creds = this.cfg.credentials as NonNullable<SilexxConfig['credentials']>;
    const body: LoginRequest = {
      application_name: 'dipsea-voice-order-entry',
      application_version: '1.0.0',
      domain: LOGIN_DOMAIN,
      password: creds.password,
      username: creds.username,
    };
    const issuedAt = this.now();
    const out = await this.send(PATHS.login, body);
    this.logins += 1;
    // Error text never includes the request (it holds the password) or Silexx's reply.
    if (out.kind !== 'response') throw new SilexxRequestError(`Could not sign in to Silexx: ${out.reason}`);
    if (out.status !== 200) throw new SilexxRequestError(`Silexx sign-in was refused (${out.status}).`);
    const token = (out.body as Record<string, unknown> | undefined)?.[LOGIN_TOKEN_FIELD];
    if (typeof token !== 'string' || token === '') throw new SilexxRequestError('Silexx sign-in returned no token.');
    this.token = { value: token, expiresAt: issuedAt + this.lifetimeMs };
    return token;
  }

  /**
   * Send one CreateOrder. Never retried here or by any caller: a 401 drops the
   * token (so the next attempt logs in) and is reported as an answer, not resent.
   */
  async createOrder(req: CreateOrderRequest): Promise<SendOutcome> {
    let token: string;
    try {
      token = await this.getToken();
    } catch (err) {
      return { kind: 'not_sent', reason: err instanceof Error ? err.message : 'Could not sign in to Silexx.' };
    }
    const out = await this.send(PATHS.createOrder, req, token);
    if (out.kind === 'response' && out.status === 401) this.invalidateToken();
    return out;
  }

  /**
   * All orders on the configured account. Read-only, so a 401 gets one token
   * refresh and one retry; a second 401 fails.
   */
  async listOrders(): Promise<ListedOrder[]> {
    const body: ListOrdersRequest = { account_ids: [this.accountId] };
    for (let attempt = 0; attempt < 2; attempt++) {
      const out = await this.send(PATHS.listOrders, body, await this.getToken());
      if (out.kind !== 'response') throw new SilexxRequestError(`Silexx order lookup failed: ${out.reason}`);
      if (out.status === 401 && attempt === 0) {
        this.invalidateToken();
        continue;
      }
      if (out.status === 401) break;
      if (out.status !== 200) throw new SilexxRequestError(`Silexx order lookup failed (${out.status}).`);
      const orders = (out.body as { orders?: unknown } | undefined)?.orders;
      if (orders === undefined) return [];
      if (!Array.isArray(orders)) throw new SilexxRequestError('Silexx order lookup returned a malformed list.');
      return orders.filter((o): o is ListedOrder => typeof o === 'object' && o !== null);
    }
    throw new SilexxRequestError('Silexx order lookup was refused after refreshing the session.');
  }

  /** The single exit to the network. Every guard runs here, last, in this order. */
  private async send(path: (typeof PATHS)[keyof typeof PATHS], body: unknown, token?: string): Promise<SendOutcome> {
    const url = `${this.cfg.baseUrl as string}${path}`;
    const payload = JSON.stringify(body);
    try {
      assertHostAllowed(url, this.cfg.mode, this.cfg.liveUnlocked);
      if (path === PATHS.createOrder) {
        // Check the exact bytes that would be sent, not the object we built.
        assertCreateOrderSendable(JSON.parse(payload));
        const blocked = await this.opts.blockedReason();
        if (blocked) return { kind: 'not_sent', reason: blocked };
      }
    } catch (err) {
      if (err instanceof SilexxGuardError) return { kind: 'not_sent', reason: `Blocked by a safety guard: ${err.message}` };
      throw err;
    }
    if (!this.limiter.tryAcquire(SERVICE_OF_PATH[path])) {
      return { kind: 'not_sent', reason: 'Too many Silexx requests this minute; nothing was sent.' };
    }

    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: payload,
        signal: AbortSignal.timeout(this.cfg.timeoutMs),
      });
    } catch (err) {
      if (isConnectionRefused(err)) return { kind: 'not_sent', reason: 'Silexx is unreachable (connection refused).' };
      const name = (err as { name?: string }).name;
      return { kind: 'ambiguous', reason: name === 'TimeoutError' ? 'Silexx did not respond in time.' : 'Connection lost after sending.' };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(await res.text());
    } catch {
      parsed = undefined;
    }
    return { kind: 'response', status: res.status, body: parsed };
  }
}
