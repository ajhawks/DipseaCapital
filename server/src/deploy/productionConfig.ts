/**
 * Deployment configuration (S4.6). Two jobs, both run once at startup:
 *
 * 1. Fill in values the hosting platform already knows. On Render, the public
 *    URL comes from RENDER_EXTERNAL_URL, and the app sits behind exactly one
 *    proxy (Render's load balancer), so TRUST_PROXY defaults to 1. On Oracle
 *    (S4.7, DEPLOY_TARGET=oracle) the one proxy is Caddy.
 * 2. Refuse to start in production when something critical is missing or
 *    unsafe, with a clear message instead of a half-working deploy. Hosted
 *    deploys (Render, or any DEPLOY_TARGET other than `local`) also get the
 *    hosting rules: nothing Silexx, and no language model outside the firm's
 *    own box (ADR 001).
 *
 * Only names and reasons are reported, never values.
 */

type Env = NodeJS.ProcessEnv;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

const isRender = (env: Env): boolean => env['RENDER'] === 'true';

/**
 * A hosted deploy: Render, or an explicit DEPLOY_TARGET (e.g. `oracle`, set in
 * deploy/oracle/docker-compose.yml). `local` (or unset) is a developer machine
 * or a local smoke test of the image.
 */
export function isHosted(env: Env = process.env): boolean {
  const target = env['DEPLOY_TARGET']?.trim().toLowerCase();
  return isRender(env) || (!!target && target !== 'local');
}

/**
 * The only internal model host a hosted deploy may name, and only when the
 * owner has turned it on with ALLOW_INTERNAL_LLM=ollama (the compose `llm`
 * profile, pending owner decision D12). Never on Render, which has no such service.
 */
const INTERNAL_LLM_HOST = 'ollama';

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
  // One proxy hop on every hosted target: Render's load balancer, or Caddy on Oracle.
  if (!env['TRUST_PROXY'] && isHosted(env)) env['TRUST_PROXY'] = '1';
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

  if (isHosted(env)) problems.push(...hostedProblems(env));

  return problems;
}

/**
 * Hosting rules (Render and Oracle alike). Render's wording is unchanged; other
 * targets say "on a hosted deploy". Names only, never values.
 */
function hostedProblems(env: Env): string[] {
  const problems: string[] = [];
  const render = isRender(env);
  const where = render ? 'on Render' : 'on a hosted deploy';
  const mode = env['SILEXX_MODE'] || 'off';
  if (mode !== 'off')
    problems.push(`SILEXX_MODE must be off ${where}: nothing hosted connects to Silexx.`);
  const present = SILEXX_SECRETS.filter((k) => env[k]);
  if (present.length > 0)
    problems.push(`Silexx settings must not be set ${where}: ${present.join(', ')}.`);

  // ADR 001: the language model runs on the firm's own machine only. Hosted, the
  // rule-based fast path drafts typical orders; anything needing the model gets
  // "parsing service unavailable". Never point hosting at a remote model. The one
  // exception (Oracle, owner decision D12) is the internal `ollama` service on the
  // same VM, and only when ALLOW_INTERNAL_LLM=ollama says so explicitly.
  const allowInternal = render ? '' : (env['ALLOW_INTERNAL_LLM']?.trim() ?? '');
  if (allowInternal && allowInternal !== INTERNAL_LLM_HOST)
    problems.push(
      `ALLOW_INTERNAL_LLM may only be empty or "${INTERNAL_LLM_HOST}" (the internal model service).`,
    );
  const llm = env['LLM_BASE_URL']?.trim();
  if (llm && !isLoopbackUrl(llm)) {
    const internalOk = allowInternal === INTERNAL_LLM_HOST && isInternalLlmUrl(llm);
    if (!internalOk)
      problems.push(
        render
          ? 'LLM_BASE_URL must be unset or loopback on Render: the language model is local only (ADR 001).'
          : `LLM_BASE_URL must be unset or loopback on a hosted deploy (or http://${INTERNAL_LLM_HOST}:<port> with ALLOW_INTERNAL_LLM=${INTERNAL_LLM_HOST}): the language model is local only (ADR 001).`,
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
  if (isHosted(env) && !isRender(env) && !env['WHISPER_URL']?.trim())
    warnings.push('WHISPER_URL not set: voice is unavailable on this deploy (typing still works).');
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

/** Exactly http://ollama[:port][/path]: no credentials, no other host or scheme. */
function isInternalLlmUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (
      url.protocol === 'http:' &&
      url.hostname.toLowerCase() === INTERNAL_LLM_HOST &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

function isLoopbackUrl(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return host === 'localhost' || host === '::1' || /^127\./.test(host);
  } catch {
    return false;
  }
}
