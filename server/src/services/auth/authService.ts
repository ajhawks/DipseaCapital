import QRCode from 'qrcode';
import type { ApiErrorCode, LoginResponse } from '@silexx/shared';
import { getStore, type StoredUser } from '../store/store.js';
import { dummyPasswordHash, hashPassword, passwordProblem, verifyPassword } from './passwords.js';
import { createSession, destroySession, destroyUserSessions, useSession, type Session } from './sessions.js';
import { newTotpSecret, otpauthUri, verifyTotp } from './totp.js';

/**
 * Two-step sign-in: password, then a code from an authenticator app. A user
 * without an enrolled authenticator is shown a QR code after the password step
 * and must confirm it with a valid code before getting a session.
 *
 * Every outcome is audited. Failures return one generic message so the
 * response never reveals whether a username exists.
 */

export class AuthError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

const ISSUER = 'Voice Order Entry';
const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;
const GENERIC = 'Invalid username or password.';

const userIdOf = (username: string): string => username.trim().toLowerCase();
const nowSeconds = (): number => Math.floor(Date.now() / 1000);

export async function createUser(username: string, password: string, createdBy: string): Promise<void> {
  const id = userIdOf(username);
  if (!/^[a-z0-9._-]{3,64}$/.test(id)) throw new AuthError(400, 'INVALID_REQUEST', 'Username must be 3-64 characters: letters, digits, dot, dash, underscore.');
  const problem = passwordProblem(password, id);
  if (problem) throw new AuthError(400, 'INVALID_REQUEST', problem);
  const passwordHash = await hashPassword(password);
  await getStore().transaction(async (tx) => {
    if (await tx.getUser(id)) throw new AuthError(409, 'INVALID_STATE', `User "${id}" already exists.`);
    await tx.putUser({ id, username: id, passwordHash, failedAttempts: 0, createdAt: tx.now() });
    await tx.audit({ userId: createdBy, event: 'AUTH_USER_CREATED', data: { user: id } });
  });
}

/** Count a failure and lock the account when it reaches the threshold. */
async function recordFailure(id: string, stage: 'password' | 'mfa', ip: string | undefined): Promise<void> {
  await getStore().transaction(async (tx) => {
    const u = await tx.getUser(id);
    if (!u) {
      await tx.audit({ userId: id, event: 'AUTH_LOGIN_FAILED', data: { stage, reason: 'unknown_user', ip } });
      return;
    }
    const failedAttempts = u.failedAttempts + 1;
    const locks = failedAttempts >= MAX_FAILURES;
    const updated: StoredUser = {
      ...u,
      failedAttempts: locks ? 0 : failedAttempts,
      ...(locks ? { lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() } : {}),
    };
    await tx.putUser(updated);
    await tx.audit({ userId: id, event: 'AUTH_LOGIN_FAILED', data: { stage, failedAttempts, ip } });
    if (locks) await tx.audit({ userId: id, event: 'AUTH_ACCOUNT_LOCKED', data: { until: updated.lockedUntil, ip } });
  });
}

function assertUsable(u: StoredUser | undefined): asserts u is StoredUser {
  if (!u || u.disabled) throw new AuthError(401, 'UNAUTHORIZED', GENERIC);
  if (u.lockedUntil && Date.parse(u.lockedUntil) > Date.now()) {
    throw new AuthError(423, 'ACCOUNT_LOCKED', `Too many failed attempts. Try again after ${new Date(u.lockedUntil).toLocaleTimeString()}.`);
  }
}

/** Step 1. On success returns a short-lived pending session plus what the second step needs. */
export async function loginWithPassword(
  username: string,
  password: string,
  ip: string | undefined,
): Promise<{ pending: Session; response: LoginResponse }> {
  const id = userIdOf(username);
  const user = await getStore().transaction((tx) => tx.getUser(id));
  // Always run one scrypt so a missing user takes as long as a wrong password.
  const ok = await verifyPassword(password, user?.passwordHash ?? (await dummyPasswordHash()));
  if (user?.lockedUntil && Date.parse(user.lockedUntil) > Date.now()) assertUsable(user);
  if (!ok || !user || user.disabled) {
    await recordFailure(id, 'password', ip);
    throw new AuthError(401, 'UNAUTHORIZED', GENERIC);
  }
  assertUsable(user);

  const pending = await createSession(id, 'awaiting_mfa');
  if (user.totpSecret) return { pending, response: { next: 'mfa' } };

  // Not enrolled yet: keep one pending secret so the QR stays the same across retries.
  const secret = await getStore().transaction(async (tx) => {
    const u = (await tx.getUser(id)) as StoredUser;
    if (u.pendingTotpSecret) return u.pendingTotpSecret;
    const s = newTotpSecret();
    await tx.putUser({ ...u, pendingTotpSecret: s });
    return s;
  });
  const uri = otpauthUri(secret, id, ISSUER);
  return {
    pending,
    response: { next: 'enroll', enrollment: { qrDataUrl: await QRCode.toDataURL(uri, { margin: 1, width: 220 }), secret } },
  };
}

/** Step 2. Verifies the authenticator code (and completes enrollment) and issues a full session. */
export async function completeMfa(pendingId: string | undefined, code: string, ip: string | undefined): Promise<Session> {
  const pending = await useSession(pendingId, 'awaiting_mfa');
  if (!pending) throw new AuthError(401, 'SESSION_EXPIRED', 'Your sign-in timed out. Enter your password again.');
  const id = pending.userId;

  const outcome = await getStore().transaction(async (tx) => {
    const u = await tx.getUser(id);
    assertUsable(u);
    const enrolling = !u.totpSecret;
    const secret = u.totpSecret ?? u.pendingTotpSecret;
    if (!secret) throw new AuthError(401, 'SESSION_EXPIRED', 'Your sign-in timed out. Enter your password again.');
    const step = verifyTotp(secret, code.trim(), nowSeconds(), u.totpLastStep);
    if (step === null) return 'bad_code' as const;
    const { pendingTotpSecret: _p, lockedUntil: _l, ...rest } = u;
    await tx.putUser({ ...rest, totpSecret: secret, totpLastStep: step, failedAttempts: 0 });
    if (enrolling) await tx.audit({ userId: id, event: 'AUTH_MFA_ENROLLED', data: { ip } });
    await tx.audit({ userId: id, event: 'AUTH_LOGIN_SUCCEEDED', data: { ip } });
    return 'ok' as const;
  });

  if (outcome === 'bad_code') {
    await recordFailure(id, 'mfa', ip);
    throw new AuthError(401, 'INVALID_CODE', 'That code is not valid. Check your authenticator app and try again.');
  }
  // New id after authentication, so a pre-login id can never become a signed-in one.
  await destroySession(pending.id);
  return createSession(id, 'authenticated');
}

export async function logout(sessionId: string | undefined, userId: string | undefined, ip: string | undefined): Promise<void> {
  await destroySession(sessionId);
  if (userId) await getStore().transaction(async (tx) => tx.audit({ userId, event: 'AUTH_LOGOUT', data: { ip } }));
}

/** Admin: clear a user's authenticator so they enroll again at next sign-in (lost phone). */
export async function resetMfa(username: string, by: string): Promise<void> {
  const id = userIdOf(username);
  await getStore().transaction(async (tx) => {
    const u = await tx.getUser(id);
    if (!u) throw new AuthError(404, 'NOT_FOUND', `No user "${id}".`);
    const { totpSecret: _t, pendingTotpSecret: _p, totpLastStep: _s, ...rest } = u;
    await tx.putUser(rest);
    await tx.audit({ userId: by, event: 'AUTH_MFA_ENROLLED', data: { user: id, reset: true } });
  });
  await destroyUserSessions(id);
}

/** Admin: lift a lockout early. */
export async function unlockUser(username: string, by: string): Promise<void> {
  const id = userIdOf(username);
  await getStore().transaction(async (tx) => {
    const u = await tx.getUser(id);
    if (!u) throw new AuthError(404, 'NOT_FOUND', `No user "${id}".`);
    const { lockedUntil: _l, ...rest } = u;
    await tx.putUser({ ...rest, failedAttempts: 0 });
    await tx.audit({ userId: by, event: 'AUTH_ACCOUNT_LOCKED', data: { user: id, unlocked: true } });
  });
}
