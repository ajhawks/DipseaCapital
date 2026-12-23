import { MemoryStore } from './memoryStore.js';
import { migrate } from './migrations.js';
import { PgStore } from './pgStore.js';
import type { Store } from './types.js';

/**
 * Store selection. DATABASE_URL → PostgreSQL (the real store, S1.7).
 * Without it, an in-memory store that forgets everything on restart; refused
 * in production so a misconfigured deploy can't silently lose drafts and audit.
 */

export type { DraftFilter, HandoffAttemptRecord, HandoffAttemptRepo, KillSwitch, OAuthStateRecord, OAuthStateRepo, SessionRecord, SessionStage, Store, StoredDraft, StoredUser, Tx } from './types.js';
export { MemoryStore } from './memoryStore.js';
export { PgStore } from './pgStore.js';

let defaultStore: Store | undefined;

export function storeFromEnv(): Store {
  const url = process.env['DATABASE_URL'];
  if (url) return new PgStore({ connectionString: url, ssl: process.env['DATABASE_SSL'] === 'true' });
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error('DATABASE_URL is required in production.');
  }
  return new MemoryStore();
}

export function getStore(): Store {
  defaultStore ??= storeFromEnv();
  return defaultStore;
}

/** Tests swap in a fresh store. */
export function setStore(store: Store): void {
  defaultStore = store;
}

/** Startup: apply pending migrations when backed by Postgres. Returns what was applied. */
export async function prepareStore(store: Store = getStore()): Promise<string[]> {
  return store instanceof PgStore ? migrate(store.pool) : [];
}
