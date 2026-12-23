/**
 * Deployment configuration (S4.6). Two jobs, both run once at startup:
 *
 * 1. Fill in values the hosting platform already knows. On Render, the public
 *    URL comes from RENDER_EXTERNAL_URL, and the app sits behind exactly one
 *    proxy (Render's load balancer), so TRUST_PROXY defaults to 1.
 * 2. Refuse to start in production when something critical is missing or
 *    unsafe, with a clear message instead of a half-working deploy.
 *
 * Only names and reasons are reported, never values.
 */

type Env = NodeJS.ProcessEnv;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

const isRender = (env: Env): boolean => env['RENDER'] === 'true';

/** Silexx settings that must never be present on a hosted deploy (SILEXX_MODE=off only). */
const SILEXX_SECRETS = [
  'SILEXX_USERNAME',
  'SILEXX_PASSWORD',
  'SILEXX_ACCOUNT_ID',
  'SILEXX_HOST',
  'SILEXX_LIVE_UNLOCK',
] as const;

/** Sets platform-derived defaults on `env` (only where the variable is unset or empty). */
export function applyPlatformDefaults(env: Env = process.env): void {
  if (!env['PUBLIC_URL'] && env['RENDER_EXTERNAL_URL'])
    env['PUBLIC_URL'] = env['RENDER_EXTERNAL_URL'];
  if (!env['TRUST_PROXY'] && isRender(env)) env['TRUST_PROXY'] = '1';
  if (!env['ALLOWED_ORIGINS'] && env['NODE_ENV'] === 'production' && env['PUBLIC_URL']) {
    const origin = originOf(env['PUBLIC_URL']);
    if (origin) env['ALLOWED_ORIGINS'] = origin;
  }
}

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/**
 * What stops a production start. Empty outside production. Each entry names the
 * variable and why; values are never included.
 */
export function productionConfigProblems(env: Env = process.env): string[] {
  if (env['NODE_ENV'] !== 'production') return [];
  const problems: string[] = [];

  if (!env['DATABASE_URL'])
    problems.push(
      'DATABASE_URL is not set: production needs PostgreSQL (drafts, audit, users, sessions).',
    );

  const publicUrl = env['PUBLIC_URL'];
  let loopback = false;
  if (!publicUrl) {
    problems.push(
      'PUBLIC_URL is not set: it is the address people open, and the Google redirect URI is built from it.',
    );
  } else {
    let url: URL | undefined;
    try {
      url = new URL(publicUrl);
    } catch {
      problems.push('PUBLIC_URL is not a valid URL.');
    }
    if (url) {
      loopback = LOOPBACK.has(url.hostname);
      // Plain http is allowed only on this machine (a local smoke test of the image).
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
        problems.push(
          'PUBLIC_URL must use https:// in production (plain http only for localhost).',
        );
      }
      const origins = (env['ALLOWED_ORIGINS'] ?? '').split(',').map((o) => o.trim());
      if (!origins.includes(url.origin)) {
        problems.push(
          'ALLOWED_ORIGINS does not include the PUBLIC_URL origin, so every change request would be refused.',
        );
      }
    }
  }

  if (env['COOKIE_SECURE'] === 'false' && !loopback) {
    problems.push(
      'COOKIE_SECURE=false is not allowed in production: session cookies must be Secure.',
    );
  }

  if (isRender(env)) {
    const mode = env['SILEXX_MODE'] || 'off';
    if (mode !== 'off')
      problems.push('SILEXX_MODE must be off on Render: nothing hosted connects to Silexx.');
    const present = SILEXX_SECRETS.filter((k) => env[k]);
    if (present.length > 0)
      problems.push(`Silexx settings must not be set on Render: ${present.join(', ')}.`);
    // ADR 001: the language model runs on a local machine only. On Render the
    // rule-based fast path drafts typical orders; anything needing the model gets
    // "parsing service unavailable". Never point hosting at a remote model.
    const llm = env['LLM_BASE_URL']?.trim();
    if (llm && !isLoopbackUrl(llm))
      problems.push(
        'LLM_BASE_URL must be unset or loopback on Render: the language model is local only (ADR 001).',
      );
  }

  return problems;
}

/** Things worth a log line but not a refusal. Names only. */
export function productionConfigWarnings(env: Env = process.env): string[] {
  if (env['NODE_ENV'] !== 'production') return [];
  const warnings: string[] = [];
  if (!env['GOOGLE_CLIENT_ID'] || !env['GOOGLE_CLIENT_SECRET']) {
    warnings.push(
      'GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET not set: sign-in is unavailable until they are added.',
    );
  }
  if (!env['TRUST_PROXY'])
    warnings.push(
      'TRUST_PROXY not set: behind a proxy, rate limits and audit see the proxy address.',
    );
  return warnings;
}

/**
 * Express `trust proxy` from TRUST_PROXY. A number is a hop count ("1" = one
 * proxy, Render's load balancer); "true"/"false" are booleans; anything else is
 * passed through as Express's list of trusted addresses (e.g. "loopback").
 * Express treats the string "1" as an IP address, so it has to be converted.
 */
export function parseTrustProxy(value: string | undefined): number | boolean | string | undefined {
  const v = value?.trim();
  if (!v) return undefined;
  if (/^\d+$/.test(v)) return Number(v);
  if (v === 'true') return true;
  if (v === 'false') return false;
  return v;
}

function isLoopbackUrl(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return host === 'localhost' || host === '::1' || /^127\./.test(host);
  } catch {
    return false;
  }
}
