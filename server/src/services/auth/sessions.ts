import { randomBytes } from 'node:crypto';
import { getStore, type SessionRecord, type SessionStage } from '../store/store.js';

/**
 * Server-side sessions. The browser only holds an opaque random id in an
 * httpOnly cookie; nothing about the user is readable or forgeable client-side.
 *
 * Sessions live in the store (Postgres in production, S1.7), so a restart or
 * deploy keeps people signed in. Postgres stores only a hash of each id.
 */

export type { SessionStage } from '../store/store.js';
export type Session = SessionRecord;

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

export async function createSession(userId: string, stage: SessionStage, now = Date.now()): Promise<Session> {
  const s: Session = { id: randomBytes(32).toString('base64url'), userId, stage, createdAt: now, lastSeenAt: now };
  await getStore().sessions.create(s);
  return s;
}

/** Look up a live session in the given stage, sliding its idle timer. Expired sessions are deleted. */
export async function useSession(id: string | undefined, stage: SessionStage, now = Date.now()): Promise<Session | undefined> {
  if (!id) return undefined;
  const repo = getStore().sessions;
  const s = await repo.get(id);
  if (!s) return undefined;
  const { pendingMs, idleMs, absoluteMs } = sessionLimits();
  const expired =
    s.stage === 'awaiting_mfa'
      ? now - s.createdAt > pendingMs
      : now - s.lastSeenAt > idleMs || now - s.createdAt > absoluteMs;
  if (expired) {
    await repo.delete(id);
    return undefined;
  }
  if (s.stage !== stage) return undefined;
  await repo.touch(id, now);
  return { ...s, lastSeenAt: now };
}

export async function destroySession(id: string | undefined): Promise<void> {
  if (id) await getStore().sessions.delete(id);
}

/** Sign a user out everywhere (e.g. account disabled, authenticator reset). */
export async function destroyUserSessions(userId: string): Promise<void> {
  await getStore().sessions.deleteForUser(userId);
}
