import { randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import type { AdminUser, ApiErrorCode, PendingSignIn } from '@silexx/shared';
import type { AuditEvent } from '../audit/chain.js';
import { getStore, type StoredUser } from '../store/store.js';
import { finishAuthorization, googleSettings, startAuthorization, type GoogleSettings } from './google.js';
import { BACKUP_CODE_COUNT, hashSecret, looksLikeBackupCode, newBackupCode, normalizeBackupCode, verifySecret } from './secrets.js';
import { createSession, destroySession, destroyUserSessions, useSession, type Session } from './sessions.js';
import { newTotpSecret, otpauthUri, verifyTotp } from './totp.js';

/**
 * Sign-in (S4.1, Revision 3): Sign in with Google, then an authenticator code.
 * There are no passwords and no self-sign-up.
 *
 * 1. Google proves the identity. The app accepts it only if the account is in
 *    the company Workspace domain, the email is verified, and an admin added
 *    that email beforehand. The Google account id is bound at first sign-in.
 * 2. The person then enters a 6-digit authenticator code (or a one-time backup
 *    code). First sign-in enrolls the authenticator by QR and issues backup codes.
 *
 * Every outcome is audited. Tokens, secrets and codes never are.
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
const OAUTH_TTL_MS = 10 * 60_000;
const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

const nowSeconds = (): number => Math.floor(Date.now() / 1000);
const normEmail = (email: string): string => email.trim().toLowerCase();

function requireGoogle(): GoogleSettings {
  const s = googleSettings();
  if (!s) throw new AuthError(503, 'SIGNIN_UNAVAILABLE', 'Google sign-in is not configured on this server.');
  return s;
}

async function audit(userId: string, event: AuditEvent, data: Record<string, unknown>): Promise<void> {
  await getStore().transaction((tx) => tx.audit({ userId, event, data }));
}

// ── Accounts (admin) ──────────────────────────────────────────────────────────

export async function addUser(emailInput: string, isAdmin: boolean, by: string): Promise<StoredUser> {
  const email = normEmail(emailInput);
  const domain = googleSettings()?.domain ?? (process.env['ALLOWED_GOOGLE_DOMAIN'] ?? 'dipseacapital.com').toLowerCase();
  if (!EMAIL.test(email)) throw new AuthError(400, 'INVALID_REQUEST', 'Enter a valid email address.');
  if (!email.endsWith(`@${domain}`)) throw new AuthError(400, 'INVALID_REQUEST', `Only @${domain} accounts can be added.`);
  return getStore().transaction(async (tx) => {
    if (await tx.getUser(email)) throw new AuthError(409, 'INVALID_STATE', `${email} is already a user.`);
    const user: StoredUser = { id: email, email, isAdmin, failedAttempts: 0, createdAt: tx.now(), createdBy: by };
    await tx.putUser(user);
    await tx.audit({ userId: by, event: 'AUTH_USER_CREATED', data: { user: email, isAdmin } });
    return user;
  });
}

async function updateUser(
  emailInput: string,
  by: string,
  event: AuditEvent,
  change: (u: StoredUser) => StoredUser,
): Promise<StoredUser> {
  const id = normEmail(emailInput);
  return getStore().transaction(async (tx) => {
    const u = await tx.getUser(id);
    if (!u) throw new AuthError(404, 'NOT_FOUND', `No user ${id}.`);
    const updated = change(u);
    await tx.putUser(updated);
    await tx.audit({ userId: by, event, data: { user: id } });
    return updated;
  });
}

/** Lost phone: clear the authenticator and backup codes; they enroll again at next sign-in. */
export async function resetMfa(email: string, by: string): Promise<void> {
  const u = await updateUser(email, by, 'AUTH_MFA_RESET', (u) => {
    const { totpSecret: _t, pendingTotpSecret: _p, totpLastStep: _s, backupCodeHashes: _b, ...rest } = u;
    return rest;
  });
  await destroyUserSessions(u.id);
}

export async function unlockUser(email: string, by: string): Promise<void> {
  await updateUser(email, by, 'AUTH_ACCOUNT_UNLOCKED', (u) => {
    const { lockedUntil: _l, ...rest } = u;
    return { ...rest, failedAttempts: 0 };
  });
}

export async function setDisabled(email: string, disabled: boolean, by: string): Promise<void> {
  if (normEmail(email) === by && disabled) throw new AuthError(400, 'INVALID_REQUEST', "You can't disable your own account.");
  const u = await updateUser(email, by, disabled ? 'AUTH_USER_DISABLED' : 'AUTH_USER_ENABLED', (u) => ({ ...u, disabled }));
  if (disabled) await destroyUserSessions(u.id);
}

export async function listUsers(): Promise<AdminUser[]> {
  const now = Date.now();
  return (await getStore().listUsers())
    .filter((u) => typeof u.email === 'string')
    .map((u) => ({
      email: u.email,
      isAdmin: u.isAdmin,
      enrolled: Boolean(u.totpSecret),
      locked: Boolean(u.lockedUntil && Date.parse(u.lockedUntil) > now),
      disabled: Boolean(u.disabled),
      createdAt: u.createdAt,
      ...(u.lastSignInAt ? { lastSignInAt: u.lastSignInAt } : {}),
    }))
    .sort((a, b) => a.email.localeCompare(b.email));
}

export async function getUser(id: string): Promise<StoredUser | undefined> {
  return getStore().transaction((tx) => tx.getUser(id));
}

// ── Step 1: Google ────────────────────────────────────────────────────────────

/** Begin Google sign-in. Returns the Google URL and an opaque id for the browser cookie. */
export async function beginGoogleSignIn(): Promise<{ txId: string; url: string }> {
  const s = requireGoogle();
  const start = await startAuthorization(s);
  const txId = randomBytes(32).toString('base64url');
  await getStore().oauthStates.put(txId, { state: start.state, nonce: start.nonce, codeVerifier: start.codeVerifier, createdAt: Date.now() });
  return { txId, url: start.url };
}

/** Why a Google sign-in was refused; the client turns it into a short message. */
export type SignInRefusal = 'expired' | 'google_failed' | 'wrong_domain' | 'not_allowed' | 'locked' | 'unavailable';

export class SignInRefused extends Error {
  constructor(readonly reason: SignInRefusal) {
    super(reason);
    this.name = 'SignInRefused';
  }
}

/** Finish Google sign-in: validate the identity, apply domain + allowlist, and open a pending (pre-MFA) session. */
export async function finishGoogleSignIn(txId: string | undefined, callbackUrl: URL, ip: string | undefined): Promise<Session> {
  const s = googleSettings();
  if (!s) throw new SignInRefused('unavailable');
  const pending = txId ? await getStore().oauthStates.take(txId) : undefined;
  if (!pending || Date.now() - pending.createdAt > OAUTH_TTL_MS) throw new SignInRefused('expired');

  let identity;
  try {
    identity = await finishAuthorization(s, callbackUrl, pending);
  } catch (err) {
    await audit('anonymous', 'AUTH_LOGIN_FAILED', { stage: 'google', reason: err instanceof Error ? err.name : 'error', ip });
    throw new SignInRefused('google_failed');
  }

  // Domain: the Workspace claim, a verified email, and the email's own domain must all agree.
  if (!identity.emailVerified || identity.hd !== s.domain || !identity.email.endsWith(`@${s.domain}`)) {
    await audit('anonymous', 'AUTH_DOMAIN_REJECTED', {
      emailDomain: identity.email.split('@')[1] ?? '',
      hd: identity.hd ?? null,
      emailVerified: identity.emailVerified,
      ip,
    });
    throw new SignInRefused('wrong_domain');
  }

  const outcome = await getStore().transaction(async (t) => {
    const u = await t.getUser(identity.email);
    if (!u || u.disabled) {
      await t.audit({ userId: identity.email, event: 'AUTH_NOT_ALLOWLISTED', data: { disabled: Boolean(u?.disabled), ip } });
      return 'not_allowed' as const;
    }
    // Bound at first sign-in: a different Google account with this email (e.g. after re-creation) is refused.
    if (u.googleSub && u.googleSub !== identity.sub) {
      await t.audit({ userId: u.id, event: 'AUTH_LOGIN_FAILED', data: { stage: 'google', reason: 'google_account_changed', ip } });
      return 'not_allowed' as const;
    }
    if (u.lockedUntil && Date.parse(u.lockedUntil) > Date.now()) return 'locked' as const;
    if (!u.googleSub) await t.putUser({ ...u, googleSub: identity.sub });
    await t.audit({ userId: u.id, event: 'AUTH_GOOGLE_SIGNIN', data: { ip } });
    return { userId: u.id };
  });
  if (outcome === 'not_allowed' || outcome === 'locked') throw new SignInRefused(outcome);
  return createSession(outcome.userId, 'awaiting_mfa');
}

// ── Step 2: authenticator ─────────────────────────────────────────────────────

async function pendingUser(pendingId: string | undefined): Promise<{ session: Session; user: StoredUser }> {
  const session = await useSession(pendingId, 'awaiting_mfa');
  const user = session ? await getUser(session.userId) : undefined;
  if (!session || !user || user.disabled) throw new AuthError(401, 'SESSION_EXPIRED', 'Your sign-in timed out. Sign in with Google again.');
  if (user.lockedUntil && Date.parse(user.lockedUntil) > Date.now()) {
    throw new AuthError(423, 'ACCOUNT_LOCKED', `Too many wrong codes. Try again after ${new Date(user.lockedUntil).toLocaleTimeString()}.`);
  }
  return { session, user };
}

/** What the second step needs: a code prompt, or the QR code for first-time enrollment. */
export async function pendingSignIn(pendingId: string | undefined): Promise<PendingSignIn> {
  const { user } = await pendingUser(pendingId);
  if (user.totpSecret) return { next: 'mfa', email: user.email };
  // Keep one pending secret so the QR stays the same across reloads.
  const secret = await getStore().transaction(async (tx) => {
    const u = (await tx.getUser(user.id)) as StoredUser;
    if (u.pendingTotpSecret) return u.pendingTotpSecret;
    const fresh = newTotpSecret();
    await tx.putUser({ ...u, pendingTotpSecret: fresh });
    return fresh;
  });
  const qrDataUrl = await QRCode.toDataURL(otpauthUri(secret, user.email, ISSUER), { margin: 1, width: 220 });
  return { next: 'enroll', email: user.email, enrollment: { qrDataUrl, secret } };
}

async function recordFailure(id: string, stage: 'mfa' | 'step_up', ip: string | undefined): Promise<void> {
  await getStore().transaction(async (tx) => {
    const u = await tx.getUser(id);
    if (!u) return;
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
  if (stage === 'step_up') {
    const u = await getUser(id);
    if (u?.lockedUntil && Date.parse(u.lockedUntil) > Date.now()) await destroyUserSessions(id);
  }
}

/** Which backup code (by index) matches, if any. Every stored hash is checked, so timing doesn't reveal the position. */
async function matchBackupCode(user: StoredUser, input: string): Promise<number | undefined> {
  const code = normalizeBackupCode(input);
  const results = await Promise.all((user.backupCodeHashes ?? []).map((h) => verifySecret(code, h)));
  const i = results.indexOf(true);
  return i >= 0 ? i : undefined;
}

export interface MfaResult {
  session: Session;
  /** Shown once, right after enrollment. */
  backupCodes?: string[];
}

/** Verify the authenticator (or backup) code, finish enrollment if needed, and issue a full session. */
export async function completeMfa(pendingId: string | undefined, input: string, ip: string | undefined): Promise<MfaResult> {
  const { session: pending, user } = await pendingUser(pendingId);
  const code = input.trim();
  const enrolling = !user.totpSecret;
  const backupIndex = !enrolling && looksLikeBackupCode(code) ? await matchBackupCode(user, code) : undefined;
  const backupCodes = enrolling ? Array.from({ length: BACKUP_CODE_COUNT }, newBackupCode) : undefined;
  const backupHashes = backupCodes ? await Promise.all(backupCodes.map(hashSecret)) : undefined;

  const outcome = await getStore().transaction(async (tx) => {
    const u = (await tx.getUser(user.id)) as StoredUser;
    const now = tx.now();
    if (backupIndex !== undefined) {
      // Re-check against the current list: a concurrent sign-in may have used it already.
      const current = u.backupCodeHashes ?? [];
      const hash = (user.backupCodeHashes ?? [])[backupIndex];
      if (!hash || !current.includes(hash)) return 'bad_code' as const;
      const remaining = current.filter((h) => h !== hash);
      const { lockedUntil: _l, ...rest } = u;
      await tx.putUser({ ...rest, backupCodeHashes: remaining, failedAttempts: 0, lastSignInAt: now });
      await tx.audit({ userId: u.id, event: 'AUTH_BACKUP_CODE_USED', data: { remaining: remaining.length, ip } });
      await tx.audit({ userId: u.id, event: 'AUTH_LOGIN_SUCCEEDED', data: { method: 'backup_code', ip } });
      return 'ok' as const;
    }
    const secret = u.totpSecret ?? u.pendingTotpSecret;
    if (!secret) throw new AuthError(401, 'SESSION_EXPIRED', 'Your sign-in timed out. Sign in with Google again.');
    const step = verifyTotp(secret, code.replace(/\s/g, ''), nowSeconds(), u.totpLastStep);
    if (step === null) return 'bad_code' as const;
    const { pendingTotpSecret: _p, lockedUntil: _l, ...rest } = u;
    await tx.putUser({
      ...rest,
      totpSecret: secret,
      totpLastStep: step,
      failedAttempts: 0,
      lastSignInAt: now,
      ...(backupHashes ? { backupCodeHashes: backupHashes } : {}),
    });
    if (enrolling) await tx.audit({ userId: u.id, event: 'AUTH_MFA_ENROLLED', data: { backupCodesIssued: BACKUP_CODE_COUNT, ip } });
    await tx.audit({ userId: u.id, event: 'AUTH_LOGIN_SUCCEEDED', data: { method: 'totp', ip } });
    return 'ok' as const;
  });

  if (outcome === 'bad_code') {
    await recordFailure(user.id, 'mfa', ip);
    throw new AuthError(401, 'INVALID_CODE', 'That code is not valid. Check your authenticator app and try again.');
  }
  // New id after authentication, so a pre-MFA id can never become a signed-in one.
  await destroySession(pending.id);
  const session = await createSession(user.id, 'authenticated');
  return { session, ...(backupCodes ? { backupCodes } : {}) };
}

/**
 * Step-up for risky actions (user management, kill switch): a fresh authenticator
 * code from the signed-in admin, with the same replay protection as sign-in.
 * Wrong codes count toward the lockout; locking signs the admin out.
 */
export async function verifyStepUp(userId: string, input: unknown, ip: string | undefined): Promise<void> {
  const code = typeof input === 'string' ? input.replace(/\s/g, '') : '';
  const ok = await getStore().transaction(async (tx) => {
    const u = await tx.getUser(userId);
    if (!u?.totpSecret) return false;
    const step = verifyTotp(u.totpSecret, code, nowSeconds(), u.totpLastStep);
    if (step === null) return false;
    await tx.putUser({ ...u, totpLastStep: step });
    return true;
  });
  if (!ok) {
    await recordFailure(userId, 'step_up', ip);
    throw new AuthError(401, 'INVALID_CODE', 'Enter a current code from your authenticator app to confirm this change.');
  }
}

export async function logout(sessionId: string | undefined, userId: string | undefined, ip: string | undefined): Promise<void> {
  await destroySession(sessionId);
  if (userId) await audit(userId, 'AUTH_LOGOUT', { ip });
}
