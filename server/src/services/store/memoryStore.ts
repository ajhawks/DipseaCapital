import { buildRow, type AuditRow } from '../audit/chain.js';
import {
  matchesFilter,
  type HandoffAttemptRecord,
  type HandoffAttemptRepo,
  type OAuthStateRecord,
  type OAuthStateRepo,
  type KillSwitch,
  type SessionRecord,
  type SessionRepo,
  type Store,
  type StoredDraft,
  type StoredUser,
  type Tx,
} from './types.js';

interface State {
  drafts: Record<string, StoredDraft>;
  users: Record<string, StoredUser>;
  audit: AuditRow[];
  killSwitch: KillSwitch;
}

/**
 * In-memory store for unit tests and throwaway local runs. Nothing persists.
 * Transactions are serialized by a promise queue and run on a copy of the
 * state, so a throw anywhere (including an audit append) discards every change.
 */
export class MemoryStore implements Store {
  private state: State = { drafts: {}, users: {}, audit: [], killSwitch: { tripped: false } };
  private queue: Promise<unknown> = Promise.resolve();
  private readonly sessionMap = new Map<string, SessionRecord>();
  private readonly attemptMap = new Map<string, HandoffAttemptRecord>();
  private readonly oauthMap = new Map<string, OAuthStateRecord>();
  failNextAudit = false;

  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const working: State = structuredClone(this.state);
      const tx: Tx = {
        getDraft: async (id) => {
          const d = working.drafts[id];
          return d ? structuredClone(d) : undefined;
        },
        listDrafts: async (filter) =>
          Object.values(working.drafts)
            .filter((d) => matchesFilter(d, filter))
            .map((d) => structuredClone(d)),
        putDraft: async (draft) => {
          working.drafts[draft.id] = structuredClone(draft);
        },
        getUser: async (id) => {
          const u = working.users[id];
          return u ? structuredClone(u) : undefined;
        },
        putUser: async (user) => {
          working.users[user.id] = structuredClone(user);
        },
        audit: async (entry) => {
          if (this.failNextAudit) {
            this.failNextAudit = false;
            throw new Error('audit append failed (injected)');
          }
          const row = buildRow(working.audit[working.audit.length - 1], entry, new Date().toISOString());
          working.audit.push(row);
          return row;
        },
        getKillSwitch: async () => ({ ...working.killSwitch }),
        setKillSwitch: async (k) => {
          working.killSwitch = { ...k };
        },
        now: () => new Date().toISOString(),
      };
      const result = await fn(tx);
      this.state = working;
      return result;
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  async auditRows(): Promise<AuditRow[]> {
    return structuredClone(this.state.audit);
  }

  readonly sessions: SessionRepo = {
    create: async (s) => {
      this.sessionMap.set(s.id, { ...s });
    },
    get: async (id) => {
      const s = this.sessionMap.get(id);
      return s ? { ...s } : undefined;
    },
    touch: async (id, lastSeenAt) => {
      const s = this.sessionMap.get(id);
      if (s) s.lastSeenAt = lastSeenAt;
    },
    delete: async (id) => {
      this.sessionMap.delete(id);
    },
    deleteForUser: async (userId) => {
      for (const [id, s] of this.sessionMap) if (s.userId === userId) this.sessionMap.delete(id);
    },
  };

  readonly handoffAttempts: HandoffAttemptRepo = {
    get: async (key) => {
      const a = this.attemptMap.get(key);
      return a ? structuredClone(a) : undefined;
    },
    put: async (key, record) => {
      this.attemptMap.set(key, structuredClone(record));
    },
  };

  readonly oauthStates: OAuthStateRepo = {
    put: async (id, record) => {
      this.oauthMap.set(id, { ...record });
    },
    take: async (id) => {
      const r = this.oauthMap.get(id);
      this.oauthMap.delete(id);
      return r;
    },
  };

  async listUsers(): Promise<StoredUser[]> {
    return Object.values(this.state.users).map((u) => structuredClone(u));
  }

  async close(): Promise<void> {}
}
