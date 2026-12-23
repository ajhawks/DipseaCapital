import { randomBytes } from 'node:crypto';

/**
 * Server-side sessions. The browser only holds an opaque random id in an
 * httpOnly cookie; nothing about the user is readable or forgeable client-side.
 *
 * Sessions live in memory on purpose: a restart signs everyone out (fail
 * closed) while drafts, which live in the store, survive.
 */

export type SessionStage = 'awaiting_mfa' | 'authenticated';

export interface Session {
  id: string;
  userId: string;
  stage: SessionStage;
  createdAt: number;
  lastSeenAt: number;
}

const minutes = (name: string, fallback: number): number => {
  const n = Number(process.env[name]);
  return (Number.isFinite(n) && n > 0 ? n : fallback) * 60_000;
};

/** Limits: half-signed-in sessions are short; full sessions expire when idle and absolutely. */
export const sessionLimits = () => ({
  pendingMs: minutes('SESSION_PENDING_MINUTES', 5),
  idleMs: minutes('SESSION_IDLE_MINUTES', 30),
  absoluteMs: minutes('SESSION_ABSOLUTE_MINUTES', 12 * 60),
});

const sessions = new Map<string, Session>();

export function createSession(userId: string, stage: SessionStage, now = Date.now()): Session {
  const s: Session = { id: randomBytes(32).toString('base64url'), userId, stage, createdAt: now, lastSeenAt: now };
  sessions.set(s.id, s);
  return s;
}

/** Look up a live session in the given stage, sliding its idle timer. Expired sessions are deleted. */
export function useSession(id: string | undefined, stage: SessionStage, now = Date.now()): Session | undefined {
  if (!id) return undefined;
  const s = sessions.get(id);
  if (!s) return undefined;
  const { pendingMs, idleMs, absoluteMs } = sessionLimits();
  const expired =
    s.stage === 'awaiting_mfa'
      ? now - s.createdAt > pendingMs
      : now - s.lastSeenAt > idleMs || now - s.createdAt > absoluteMs;
  if (expired) {
    sessions.delete(id);
    return undefined;
  }
  if (s.stage !== stage) return undefined;
  s.lastSeenAt = now;
  return s;
}

export function destroySession(id: string | undefined): void {
  if (id) sessions.delete(id);
}

/** Sign a user out everywhere (e.g. account disabled). */
export function destroyUserSessions(userId: string): void {
  for (const [id, s] of sessions) if (s.userId === userId) sessions.delete(id);
}

/** Tests only. */
export function clearSessions(): void {
  sessions.clear();
}
