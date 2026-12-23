import { Router, type NextFunction, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import type { ApiError, SessionResponse } from '@silexx/shared';
import {
  authMiddleware,
  clearCookie,
  PENDING_COOKIE,
  readCookie,
  SESSION_COOKIE,
  sessionCookieMaxAge,
  setCookie,
} from '../middleware/auth.js';
import { AuthError, completeMfa, loginWithPassword, logout } from '../services/auth/authService.js';
import { sessionLimits, useSession } from '../services/auth/sessions.js';

const router = Router();

/** Per-IP ceiling on sign-in attempts, in addition to the per-account lockout. */
const loginLimiter = rateLimit({
  windowMs: 60_000,
  limit: () => Number(process.env['LOGIN_RATE_LIMIT_PER_MINUTE']) || 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    const body: ApiError = { error: 'Too many sign-in attempts. Wait a minute and try again.', code: 'RATE_LIMITED' };
    res.status(429).json(body);
  },
});

const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : undefined);

function sendAuthError(res: Response, err: unknown, next: NextFunction): void {
  if (err instanceof AuthError) {
    const body: ApiError = { error: err.message, code: err.code };
    res.status(err.status).json(body);
    return;
  }
  next(err);
}

router.post('/login', loginLimiter, async (req, res, next) => {
  const username = str(req.body?.username, 64);
  const password = str(req.body?.password, 256);
  if (!username || !password) {
    const body: ApiError = { error: 'Username and password are required.', code: 'INVALID_REQUEST' };
    res.status(400).json(body);
    return;
  }
  try {
    const { pending, response } = await loginWithPassword(username, password, req.ip);
    setCookie(res, PENDING_COOKIE, pending.id, sessionLimits().pendingMs, '/api/auth');
    res.json(response);
  } catch (err) {
    sendAuthError(res, err, next);
  }
});

router.post('/mfa', loginLimiter, async (req, res, next) => {
  const code = str(req.body?.code, 12);
  if (!code) {
    const body: ApiError = { error: 'Enter the 6-digit code from your authenticator app.', code: 'INVALID_REQUEST' };
    res.status(400).json(body);
    return;
  }
  try {
    const session = await completeMfa(readCookie(req.headers.cookie, PENDING_COOKIE), code, req.ip);
    clearCookie(res, PENDING_COOKIE, '/api/auth');
    setCookie(res, SESSION_COOKIE, session.id, sessionCookieMaxAge(), '/api');
    const body: SessionResponse = { userId: session.userId };
    res.json(body);
  } catch (err) {
    sendAuthError(res, err, next);
  }
});

router.get('/session', authMiddleware, (req, res) => {
  const body: SessionResponse = { userId: req.userId as string };
  res.json(body);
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
