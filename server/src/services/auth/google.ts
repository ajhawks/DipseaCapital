import * as oidc from 'openid-client';

/**
 * Google sign-in (OpenID Connect authorization code flow with PKCE, state and
 * nonce), using `openid-client`. Google proves who the person is; the app then
 * checks the company domain and its own allowlist, and still requires an
 * authenticator code.
 */

export interface GoogleSettings {
  issuer: URL;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** Workspace domain whose accounts may sign in, e.g. dipseacapital.com. */
  domain: string;
}

export function googleSettings(env: NodeJS.ProcessEnv = process.env): GoogleSettings | undefined {
  const clientId = env['GOOGLE_CLIENT_ID'];
  const clientSecret = env['GOOGLE_CLIENT_SECRET'];
  if (!clientId || !clientSecret) return undefined;
  const publicUrl = (env['PUBLIC_URL'] ?? 'http://localhost:3000').replace(/\/$/, '');
  return {
    issuer: new URL(env['GOOGLE_ISSUER'] ?? 'https://accounts.google.com'),
    clientId,
    clientSecret,
    redirectUri: env['GOOGLE_REDIRECT_URI'] ?? `${publicUrl}/api/auth/google/callback`,
    domain: (env['ALLOWED_GOOGLE_DOMAIN'] ?? 'dipseacapital.com').toLowerCase(),
  };
}

/** Plain-http issuers are only for the test suite's mock provider on this machine. */
function insecureAllowed(issuer: URL): boolean {
  return (
    issuer.protocol === 'http:' &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(issuer.hostname) &&
    process.env['NODE_ENV'] !== 'production'
  );
}

const configs = new Map<string, Promise<oidc.Configuration>>();

/** Discovery document, fetched once per issuer + client. A failed fetch is retried next time. */
export function oidcConfig(s: GoogleSettings): Promise<oidc.Configuration> {
  const key = `${s.issuer.href}|${s.clientId}`;
  let c = configs.get(key);
  if (!c) {
    c = oidc.discovery(s.issuer, s.clientId, s.clientSecret, undefined, insecureAllowed(s.issuer) ? { execute: [oidc.allowInsecureRequests] } : {});
    c.catch(() => configs.delete(key));
    configs.set(key, c);
  }
  return c;
}

/** Tests only. */
export function clearOidcCache(): void {
  configs.clear();
}

export interface AuthorizationStart {
  url: string;
  state: string;
  nonce: string;
  codeVerifier: string;
}

export async function startAuthorization(s: GoogleSettings): Promise<AuthorizationStart> {
  const config = await oidcConfig(s);
  const codeVerifier = oidc.randomPKCECodeVerifier();
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: s.redirectUri,
    scope: 'openid email',
    code_challenge: await oidc.calculatePKCECodeChallenge(codeVerifier),
    code_challenge_method: 'S256',
    state,
    nonce,
    // A hint for Google's account picker only; the real check happens on the returned token.
    hd: s.domain,
    prompt: 'select_account',
  });
  return { url: url.href, state, nonce, codeVerifier };
}

export interface GoogleIdentity {
  sub: string;
  email: string;
  emailVerified: boolean;
  /** Workspace domain claim; absent for consumer Gmail accounts. */
  hd?: string;
}

/** Exchange the code and validate the ID token (issuer, audience, expiry, nonce, PKCE, state). */
export async function finishAuthorization(
  s: GoogleSettings,
  callbackUrl: URL,
  expected: { state: string; nonce: string; codeVerifier: string },
): Promise<GoogleIdentity> {
  const config = await oidcConfig(s);
  const tokens = await oidc.authorizationCodeGrant(config, callbackUrl, {
    pkceCodeVerifier: expected.codeVerifier,
    expectedState: expected.state,
    expectedNonce: expected.nonce,
    idTokenExpected: true,
  });
  const claims = tokens.claims();
  if (!claims || typeof claims.sub !== 'string' || typeof claims['email'] !== 'string') {
    throw new Error('Google did not return an identity.');
  }
  return {
    sub: claims.sub,
    email: claims['email'].toLowerCase(),
    emailVerified: claims['email_verified'] === true,
    ...(typeof claims['hd'] === 'string' ? { hd: claims['hd'].toLowerCase() } : {}),
  };
}
