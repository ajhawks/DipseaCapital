import { CERTIFICATION_HOSTS, PRODUCTION_HOSTS, REST_BASE_PATH } from './contract.js';

/**
 * Silexx configuration (S5.2a). Locked by default: `off` unless SILEXX_MODE says
 * otherwise, and `live` needs an explicit unlock phrase on top. Nothing here is
 * ever logged or returned whole: `describe()` gives a secret-free summary.
 */

export type SilexxMode = 'off' | 'dry_run' | 'stub' | 'live';
export const SILEXX_MODES: readonly SilexxMode[] = ['off', 'dry_run', 'stub', 'live'];

/** The exact value SILEXX_LIVE_UNLOCK must have before live mode starts. */
export const LIVE_UNLOCK_PHRASE = 'I_UNDERSTAND_THIS_IS_PRODUCTION';

export type HostClass = 'loopback' | 'certification' | 'production' | 'other';

export interface SilexxCredentials {
  username: string;
  password: string;
  accountId: number;
}

export interface SilexxConfig {
  mode: SilexxMode;
  /** Present in stub and live mode only. */
  credentials?: SilexxCredentials;
  /** Base URL including /api/v1. Present in stub and live mode only. */
  baseUrl?: string;
  hostClass?: HostClass;
  liveUnlocked: boolean;
  timeoutMs: number;
}

/** Why the adapter refused to start. Messages never contain the values involved. */
export class SilexxConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SilexxConfigError';
  }
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Strip an optional port and lower-case. `[::1]:4011` → `[::1]`. */
export function hostnameOf(host: string): string {
  const h = host.trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  const colon = h.lastIndexOf(':');
  return colon > 0 && h.indexOf(':') === colon ? h.slice(0, colon) : h;
}

export function classifyHost(host: string): HostClass {
  const name = hostnameOf(host);
  if (LOOPBACK.has(name)) return 'loopback';
  if ((CERTIFICATION_HOSTS as readonly string[]).includes(name)) return 'certification';
  if ((PRODUCTION_HOSTS as readonly string[]).includes(name)) return 'production';
  return 'other';
}

/**
 * The host allowlist, applied at startup and again right before every send.
 * - stub: loopback only (a local stub; never anything on the network).
 * - live: only the four documented Silexx hosts, and only when unlocked.
 *   Production hosts are refused while locked; so is everything else.
 * - off / dry_run: no host is allowed; nothing is ever sent.
 */
export function hostRefusal(mode: SilexxMode, hostClass: HostClass, liveUnlocked: boolean): string | undefined {
  if (mode === 'off' || mode === 'dry_run') return `nothing is sent in ${mode} mode`;
  if (mode === 'stub') {
    return hostClass === 'loopback' ? undefined : 'stub mode only talks to a local stub on 127.0.0.1/localhost';
  }
  if (hostClass === 'loopback' || hostClass === 'other') return 'live mode only talks to the documented Silexx hosts';
  if (!liveUnlocked) {
    return hostClass === 'production'
      ? `production Silexx hosts are refused while live mode is locked (set SILEXX_LIVE_UNLOCK=${LIVE_UNLOCK_PHRASE})`
      : `live mode is locked (set SILEXX_LIVE_UNLOCK=${LIVE_UNLOCK_PHRASE})`;
  }
  return undefined;
}

type Env = Record<string, string | undefined>;

/** Parse and check the environment. Throws SilexxConfigError for anything unsafe or incomplete. */
export function loadSilexxConfig(env: Env = process.env): SilexxConfig {
  const rawMode = (env['SILEXX_MODE'] ?? '').trim();
  const mode = (rawMode === '' ? 'off' : rawMode) as SilexxMode;
  if (!SILEXX_MODES.includes(mode)) {
    throw new SilexxConfigError(`SILEXX_MODE must be one of ${SILEXX_MODES.join(', ')}.`);
  }
  const liveUnlocked = env['SILEXX_LIVE_UNLOCK'] === LIVE_UNLOCK_PHRASE;
  const t = Number(env['SILEXX_TIMEOUT_MS']);
  const timeoutMs = Number.isFinite(t) && t > 0 ? t : 5_000;
  const base: SilexxConfig = { mode, liveUnlocked, timeoutMs };
  if (mode === 'off' || mode === 'dry_run') return base;

  if (mode === 'live' && !liveUnlocked) {
    throw new SilexxConfigError(`SILEXX_MODE=live is locked: SILEXX_LIVE_UNLOCK must be set to ${LIVE_UNLOCK_PHRASE}.`);
  }
  const missing = ['SILEXX_USERNAME', 'SILEXX_PASSWORD', 'SILEXX_ACCOUNT_ID', 'SILEXX_HOST'].filter((k) => !(env[k] ?? '').trim());
  if (missing.length > 0) {
    throw new SilexxConfigError(`SILEXX_MODE=${mode} needs credentials; missing: ${missing.join(', ')}.`);
  }
  const accountRaw = (env['SILEXX_ACCOUNT_ID'] as string).trim();
  if (!/^[1-9][0-9]{0,15}$/.test(accountRaw)) throw new SilexxConfigError('SILEXX_ACCOUNT_ID must be a positive whole number.');

  const host = (env['SILEXX_HOST'] as string).trim();
  if (/[/\s@?#]/.test(host)) throw new SilexxConfigError('SILEXX_HOST must be a bare host name (optionally with :port), not a URL.');
  const hostClass = classifyHost(host);
  const refusal = hostRefusal(mode, hostClass, liveUnlocked);
  if (refusal) throw new SilexxConfigError(`SILEXX_HOST refused: ${refusal}.`);

  // Real Silexx hosts are HTTPS only; the local stub is plain HTTP on loopback.
  const scheme = hostClass === 'loopback' ? 'http' : 'https';
  return {
    ...base,
    credentials: {
      username: (env['SILEXX_USERNAME'] as string).trim(),
      password: env['SILEXX_PASSWORD'] as string,
      accountId: Number(accountRaw),
    },
    baseUrl: `${scheme}://${host}${REST_BASE_PATH}`,
    hostClass,
  };
}

/** Secret-free summary for startup logs. No host, account or user names. */
export function describe(cfg: SilexxConfig): { mode: SilexxMode; hostClass?: HostClass; liveUnlocked: boolean } {
  return { mode: cfg.mode, ...(cfg.hostClass ? { hostClass: cfg.hostClass } : {}), liveUnlocked: cfg.liveUnlocked };
}
