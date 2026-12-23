import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import type { ApiError, SessionResponse } from '@silexx/shared';
import {
  authMiddleware,
  clearCookie,
  OAUTH_COOKIE,
  PENDING_COOKIE,
  readCookie,
  SESSION_COOKIE,
  sessionCookieMaxAge,
  setCookie,
} from '../middleware/auth.js';
import {
  AuthError,
  beginGoogleSignIn,
  completeMfa,
  finishGoogleSignIn,
  getUser,
  logout,
  pendingSignIn,
  SignInRefused,
} from '../services/auth/authService.js';
import { googleSettings } from '../services/auth/google.js';
import { sessionLimits, useSession } from '../services/auth/sessions.js';

/**
 * Sign-in routes (S4.1, Revision 3).
 *   GET  /google/start     → redirect to Google (state, nonce, PKCE)
 *   GET  /google/callback  → validate, domain + allowlist, pending session → back to the app
 *   GET  /pending          → what the authenticator step needs (code prompt or QR)
 *   POST /mfa              → code → signed-in session (+ backup codes once, at enrollment)
 *   GET  /session, POST /logout
 */

const router = Router();
const OAUTH_PATH = '/api/auth/google';
const OAUTH_TTL_MS = 10 * 60_000;

/** Per-IP ceiling on sign-in steps, in addition to the per-account lockout. */
const signInLimiter = rateLimit({
  windowMs: 60_000,
  limit: () => Number(process.env['LOGIN_RATE_LIMIT_PER_MINUTE']) || 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    const body: ApiError = { error: 'Too many sign-in attempts. Wait a minute and try again.', code: 'RATE_LIMITED' };
    res.status(429).json(body);
  },
});

function sendAuthError(res: Response, err: unknown, next: NextFunction): void {
  if (err instanceof AuthError) {
    const body: ApiError = { error: err.message, code: err.code };
    res.status(err.status).json(body);
    return;
  }
  next(err);
}

/** Back to the app, optionally with a short reason the sign-in screen explains. Never echoes input. */
const backToApp = (res: Response, reason?: string): void => res.redirect(302, reason ? `/?signin_error=${reason}` : '/');

router.get('/google/start', signInLimiter, async (_req, res, next) => {
  if (!googleSettings()) return backToApp(res, 'unavailable');
  try {
    const { txId, url } = await beginGoogleSignIn();
    setCookie(res, OAUTH_COOKIE, txId, OAUTH_TTL_MS, OAUTH_PATH, 'Lax');
    res.redirect(302, url);
  } catch (err) {
    if (err instanceof AuthError) return backToApp(res, 'unavailable');
    // Discovery failed (Google unreachable): fail closed with a message, not a stack trace.
    next(err);
  }
});

router.get('/google/callback', signInLimiter, async (req: Request, res, next) => {
  clearCookie(res, OAUTH_COOKIE, OAUTH_PATH);
  const s = googleSettings();
  if (!s) return backToApp(res, 'unavailable');
  if (typeof req.query['error'] === 'string') return backToApp(res, 'cancelled');
  try {
    // Rebuild the callback URL from the configured redirect URI (exactly what Google was given),
    // not from the Host header, which differs behind proxies.
    const callbackUrl = new URL(s.redirectUri);
    callbackUrl.search = new URL(req.originalUrl, 'http://x').search;
    const pending = await finishGoogleSignIn(readCookie(req.headers.cookie, OAUTH_COOKIE), callbackUrl, req.ip);
    setCookie(res, PENDING_COOKIE, pending.id, sessionLimits().pendingMs, '/api/auth');
    backToApp(res);
  } catch (err) {
    if (err instanceof SignInRefused) return backToApp(res, err.reason);
    next(err);
  }
});

router.get('/pending', async (req, res, next) => {
  try {
    res.json(await pendingSignIn(readCookie(req.headers.cookie, PENDING_COOKIE)));
  } catch (err) {
    sendAuthError(res, err, next);
  }
});

router.post('/mfa', signInLimiter, async (req, res, next) => {
  const raw: unknown = req.body?.code;
  const code = typeof raw === 'string' && raw.length > 0 && raw.length <= 32 ? raw : undefined;
  if (!code) {
    const body: ApiError = { error: 'Enter the 6-digit code from your authenticator app.', code: 'INVALID_REQUEST' };
    res.status(400).json(body);
    return;
  }
  try {
    const { session, backupCodes } = await completeMfa(readCookie(req.headers.cookie, PENDING_COOKIE), code, req.ip);
    clearCookie(res, PENDING_COOKIE, '/api/auth');
    setCookie(res, SESSION_COOKIE, session.id, sessionCookieMaxAge(), '/api');
    const user = await getUser(session.userId);
    const body: SessionResponse = { userId: session.userId, isAdmin: Boolean(user?.isAdmin), ...(backupCodes ? { backupCodes } : {}) };
    res.json(body);
  } catch (err) {
    sendAuthError(res, err, next);
  }
});

router.get('/session', authMiddleware, async (req, res, next) => {
  try {
    const user = await getUser(req.userId as string);
    const body: SessionResponse = { userId: req.userId as string, isAdmin: Boolean(user?.isAdmin) };
    res.json(body);
  } catch (err) {
    next(err);
  }
});

router.post('/logout', async (req, res, next) => {
  try {
    // Signing out works even with an expired session; it just clears the cookie.
    const sid = readCookie(req.headers.cookie, SESSION_COOKIE);
    const session = await useSession(sid, 'authenticated');
    await logout(sid, session?.userId, req.ip);
    clearCookie(res, SESSION_COOKIE, '/api');
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
