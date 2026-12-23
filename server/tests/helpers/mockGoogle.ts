import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A stand-in for Google's OpenID Connect provider on 127.0.0.1, so sign-in tests
 * never contact Google. It implements discovery, JWKS and the token endpoint,
 * checks the client secret, redirect URI and PKCE verifier, and signs ID tokens
 * with RS256 exactly like the real thing.
 */

export interface MockIdentity {
  sub: string;
  email: string;
  emailVerified?: boolean;
  /** Workspace domain claim; undefined for a consumer account. */
  hd?: string | undefined;
}

interface IssuedCode {
  identity: MockIdentity;
  nonce: string;
  challenge: string;
  redirectUri: string;
}

const b64url = (b: Buffer | string): string => Buffer.from(b).toString('base64url');

export class MockGoogle {
  readonly clientId = 'test-client.apps.googleusercontent.com';
  readonly clientSecret = 'test-client-secret';
  private server!: Server;
  base = '';
  private readonly codes = new Map<string, IssuedCode>();
  private readonly keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  private readonly kid = randomBytes(8).toString('hex');
  /** Every token request body, for assertions (e.g. PKCE was sent). */
  readonly tokenRequests: URLSearchParams[] = [];

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', this.base);
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (url.pathname === '/.well-known/openid-configuration') {
        return json(200, {
          issuer: this.base,
          authorization_endpoint: `${this.base}/authorize`,
          token_endpoint: `${this.base}/token`,
          jwks_uri: `${this.base}/jwks`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
        });
      }
      if (url.pathname === '/jwks') {
        return json(200, { keys: [{ ...this.keys.publicKey.export({ format: 'jwk' }), kid: this.kid, alg: 'RS256', use: 'sig' }] });
      }
      if (url.pathname === '/token' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
          const form = new URLSearchParams(raw);
          this.tokenRequests.push(form);
          const auth = req.headers.authorization ?? '';
          const basic = auth.startsWith('Basic ') ? Buffer.from(auth.slice(6), 'base64').toString() : '';
          const [id, secret] = basic.split(':').map((p) => decodeURIComponent(p));
          const clientOk =
            (id === this.clientId && secret === this.clientSecret) ||
            (form.get('client_id') === this.clientId && form.get('client_secret') === this.clientSecret);
          if (!clientOk) return json(401, { error: 'invalid_client' });
          const issued = this.codes.get(form.get('code') ?? '');
          this.codes.delete(form.get('code') ?? ''); // single use, like Google
          if (!issued || form.get('grant_type') !== 'authorization_code') return json(400, { error: 'invalid_grant' });
          if (form.get('redirect_uri') !== issued.redirectUri) return json(400, { error: 'redirect_uri_mismatch' });
          const verifier = form.get('code_verifier') ?? '';
          if (b64url(createHash('sha256').update(verifier).digest()) !== issued.challenge) return json(400, { error: 'invalid_grant', error_description: 'PKCE' });
          return json(200, { access_token: randomBytes(16).toString('hex'), token_type: 'Bearer', expires_in: 3600, id_token: this.idToken(issued) });
        });
        return;
      }
      json(404, { error: 'not_found' });
    });
    this.server.listen(0, '127.0.0.1');
    await new Promise((r) => this.server.once('listening', r));
    this.base = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    await new Promise((r) => this.server.close(r));
  }

  private idToken(c: IssuedCode): string {
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: 'RS256', kid: this.kid, typ: 'JWT' }));
    const payload = b64url(
      JSON.stringify({
        iss: this.base,
        aud: this.clientId,
        sub: c.identity.sub,
        email: c.identity.email,
        email_verified: c.identity.emailVerified ?? true,
        ...(c.identity.hd !== undefined ? { hd: c.identity.hd } : {}),
        nonce: c.nonce,
        iat: now,
        exp: now + 3600,
      }),
    );
    const sig = createSign('RSA-SHA256').update(`${header}.${payload}`).sign(this.keys.privateKey);
    return `${header}.${payload}.${b64url(sig)}`;
  }

  /**
   * What Google does when the person picks an account: read the authorization
   * request and return the callback path (with code + state) the browser is sent to.
   */
  authorize(authorizationUrl: string, identity: MockIdentity): string {
    const u = new URL(authorizationUrl);
    if (u.origin !== this.base || u.pathname !== '/authorize') throw new Error(`not an authorization URL: ${authorizationUrl}`);
    const redirectUri = u.searchParams.get('redirect_uri') as string;
    const code = randomBytes(12).toString('hex');
    this.codes.set(code, {
      identity,
      nonce: u.searchParams.get('nonce') as string,
      challenge: u.searchParams.get('code_challenge') as string,
      redirectUri,
    });
    const cb = new URL(redirectUri);
    cb.searchParams.set('code', code);
    cb.searchParams.set('state', u.searchParams.get('state') as string);
    return cb.pathname + cb.search;
  }
}
