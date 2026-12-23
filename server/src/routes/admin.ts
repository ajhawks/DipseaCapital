import { Router, type NextFunction, type RequestHandler, type Response } from 'express';
import type { AdminUser, ApiError } from '@silexx/shared';
import { addUser, AuthError, getUser, listUsers, resetMfa, setDisabled, unlockUser, verifyStepUp } from '../services/auth/authService.js';
import { resetKillSwitch } from '../services/handoff/handoffService.js';

/**
 * Admin API (S4.1). Admins only; every change needs a fresh authenticator code
 * in the body (step-up) and is audited with the admin as the actor.
 */

const router = Router();

const requireAdmin: RequestHandler = (req, res, next) => {
  getUser(req.userId as string).then(
    (u) => {
      if (!u?.isAdmin || u.disabled) {
        const body: ApiError = { error: 'Only administrators can do this.', code: 'FORBIDDEN' };
        res.status(403).json(body);
        return;
      }
      next();
    },
    (err: unknown) => next(err),
  );
};

router.use(requireAdmin);

function fail(res: Response, err: unknown, next: NextFunction): void {
  if (err instanceof AuthError) {
    const body: ApiError = { error: err.message, code: err.code };
    res.status(err.status).json(body);
    return;
  }
  next(err);
}

router.get('/users', async (_req, res, next) => {
  try {
    const users: AdminUser[] = await listUsers();
    res.json({ users });
  } catch (err) {
    next(err);
  }
});

router.post('/users', async (req, res, next) => {
  try {
    await verifyStepUp(req.userId as string, req.body?.code, req.ip);
    const email: unknown = req.body?.email;
    if (typeof email !== 'string' || email.length > 254) throw new AuthError(400, 'INVALID_REQUEST', 'Enter a valid email address.');
    await addUser(email, req.body?.isAdmin === true, req.userId as string);
    res.status(201).json({ users: await listUsers() });
  } catch (err) {
    fail(res, err, next);
  }
});

const ACTIONS: Record<string, (email: string, by: string, body: Record<string, unknown>) => Promise<void>> = {
  'reset-mfa': (email, by) => resetMfa(email, by),
  unlock: (email, by) => unlockUser(email, by),
  disable: (email, by, body) => setDisabled(email, body['disabled'] !== false, by),
};

router.post('/users/:email/:action', async (req, res, next) => {
  const action = ACTIONS[req.params['action'] ?? ''];
  if (!action) {
    res.status(404).json({ error: 'Unknown action.', code: 'NOT_FOUND' } satisfies ApiError);
    return;
  }
  try {
    await verifyStepUp(req.userId as string, req.body?.code, req.ip);
    await action(req.params['email'] ?? '', req.userId as string, (req.body ?? {}) as Record<string, unknown>);
    res.json({ users: await listUsers() });
  } catch (err) {
    fail(res, err, next);
  }
});

router.post('/kill-switch/reset', async (req, res, next) => {
  try {
    await verifyStepUp(req.userId as string, req.body?.code, req.ip);
    const note: unknown = req.body?.note;
    if (typeof note !== 'string' || note.trim().length < 5 || note.length > 500) {
      throw new AuthError(400, 'INVALID_REQUEST', 'Say what was investigated (at least a few words).');
    }
    await resetKillSwitch(req.userId as string, note.trim());
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, next);
  }
});

export default router;
