import type { RequestHandler, Response } from 'express';
import type { ApiError } from '@silexx/shared';
import { sessionLimits, useSession } from '../services/auth/sessions.js';

/**
 * Session cookies. `sid` is the signed-in session; `sid_pending` lives only
 * between Google sign-in and the authenticator step. Both are httpOnly
 * (unreadable by page scripts) and SameSite=Strict (never sent on requests
 * started by another site).
 */

export const SESSION_COOKIE = 'sid';
export const PENDING_COOKIE = 'sid_pending';
/**
 * Ties Google's redirect back to the browser that started sign-in. SameSite=Lax,
 * because the callback arrives as a top-level navigation from Google, and Strict
 * cookies are not sent on those. It holds only an opaque, single-use id.
 */
export const OAUTH_COOKIE = 'oauth_tx';

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

// Secure by default; COOKIE_SECURE=false only for plain-http setups other than localhost.
const secure = () => process.env['COOKIE_SECURE'] !== 'false';

export function setCookie(
  res: Response,
  name: string,
  value: string,
  maxAgeMs: number,
  path: string,
  sameSite: 'Strict' | 'Lax' = 'Strict',
): void {
  res.append(
    'Set-Cookie',
    `${name}=${encodeURIComponent(value)}; Path=${path}; Max-Age=${Math.floor(maxAgeMs / 1000)}; HttpOnly; SameSite=${sameSite}${secure() ? '; Secure' : ''}`,
  );
}

export function clearCookie(res: Response, name: string, path: string): void {
  res.append('Set-Cookie', `${name}=; Path=${path}; Max-Age=0; HttpOnly; SameSite=Strict${secure() ? '; Secure' : ''}`);
}

export const sessionCookieMaxAge = (): number => sessionLimits().absoluteMs;

/** Fail closed: no live, fully signed-in session → 401. */
export const authMiddleware: RequestHandler = (req, res, next): void => {
  useSession(readCookie(req.headers.cookie, SESSION_COOKIE), 'authenticated').then(
    (session) => {
      if (!session) {
        const body: ApiError = { error: 'Your session has ended. Sign in again; your drafts are saved.', code: 'UNAUTHORIZED' };
        res.status(401).json(body);
        return;
      }
      req.userId = session.userId;
      req.sessionId = session.id;
      next();
    },
    // A store failure fails closed: the error handler returns 500, never a session.
    (err: unknown) => next(err),
  );
};
