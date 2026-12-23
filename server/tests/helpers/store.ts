import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { MemoryStore, PgStore, prepareStore, setStore, type Store } from '../../src/services/store/store.js';

/**
 * Fresh, empty store per test. With TEST_DATABASE_URL set the suite runs
 * against real Postgres, each store in its own throwaway schema (dropped
 * afterwards); otherwise an in-memory store.
 */

const url = process.env['TEST_DATABASE_URL'];
export const usingPostgres = Boolean(url);
const open: { store: Store; schema?: string }[] = [];

export async function freshStore(): Promise<Store> {
  await closeStores();
  let store: Store;
  let schema: string | undefined;
  if (url) {
    schema = `t_${randomBytes(6).toString('hex')}`;
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.end();
    store = new PgStore({ connectionString: url, schema });
    await prepareStore(store);
  } else {
    store = new MemoryStore();
  }
  open.push({ store, ...(schema !== undefined ? { schema } : {}) });
  setStore(store);
  return store;
}

export async function closeStores(): Promise<void> {
  while (open.length > 0) {
    const { store, schema } = open.pop() as { store: Store; schema?: string };
    await store.close();
    if (url && schema) {
      const admin = new pg.Client({ connectionString: url });
      await admin.connect();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  }
}
