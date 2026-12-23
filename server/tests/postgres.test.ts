/**
 * PostgreSQL-only guarantees (S1.7). Skipped unless TEST_DATABASE_URL is set;
 * CI runs them against a Postgres service.
 */
import type { OrderFields } from '@silexx/shared';
import { verifyChain } from '../src/services/audit/chain.js';
import { createSession } from '../src/services/auth/sessions.js';
import { confirmDraft, createDrafts, editDraft } from '../src/services/drafts/draftService.js';
import { MIGRATIONS } from '../src/services/store/migrations.js';
import { PgStore, prepareStore, setStore } from '../src/services/store/store.js';
import { closeStores, freshStore, usingPostgres } from './helpers/store.js';

const d = usingPostgres ? describe : describe.skip;
const ORDER: OrderFields = { side: 'BUY', quantity: 100, symbol: 'AAPL', orderType: 'LIMIT', limitPrice: 195.5, assetClass: 'EQUITY' };

let store: PgStore;

beforeEach(async () => {
  if (usingPostgres) store = (await freshStore()) as PgStore;
});
afterAll(closeStores);

/** A second store on the same schema: a second server instance, or the admin CLI. */
function secondInstance(): PgStore {
  const opts = (store.pool as unknown as { options: { connectionString: string; options: string } }).options;
  const schema = /search_path=(\w+)/.exec(opts.options)?.[1] as string;
  return new PgStore({ connectionString: opts.connectionString, schema });
}

const count = async (table: string): Promise<number> =>
  Number((await store.pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0]?.n);

d('PostgreSQL store', () => {
  it('rolls back the draft and its audit row together when anything throws (R-ATOMIC)', async () => {
    await expect(
      store.transaction(async (tx) => {
        await tx.audit({ userId: 'alice', event: 'DRAFT_CREATED', draftId: 'x' });
        throw new Error('boom after the audit insert');
      }),
    ).rejects.toThrow('boom');
    store.failNextAudit = true;
    await expect(createDrafts('alice', [{ fields: ORDER, rawSymbol: 'AAPL' }])).rejects.toThrow('injected');
    expect(await count('drafts')).toBe(0);
    expect(await count('audit_log')).toBe(0);
  });

  it('refuses UPDATE, DELETE and TRUNCATE on the audit log', async () => {
    await createDrafts('alice', [{ fields: ORDER, rawSymbol: 'AAPL' }]);
    await expect(store.pool.query(`UPDATE audit_log SET user_id = 'mallory'`)).rejects.toThrow(/append-only/);
    await expect(store.pool.query('DELETE FROM audit_log')).rejects.toThrow(/append-only/);
    await expect(store.pool.query('TRUNCATE audit_log')).rejects.toThrow(/append-only/);
    expect(verifyChain(await store.auditRows()).ok).toBe(true);
  });

  it('round-trips audit rows exactly, so the hash chain verifies after reading back', async () => {
    await store.transaction(async (tx) => {
      await tx.audit({ userId: 'alice', event: 'PARSE_REQUEST', data: { n: 0.1 + 0.2, big: 2 ** 40, s: 'ünïcødé "q"', nested: { z: 1, a: [1, { b: null }] } } });
      await tx.audit({ userId: 'alice', event: 'PARSE_REFUSAL' });
    });
    const rows = await store.auditRows();
    expect(rows.map((r) => r.seq)).toEqual([1, 2]);
    expect(verifyChain(rows)).toEqual({ ok: true, rows: 2 });
  });

  it('keeps one unbroken chain when two server instances write at the same time', async () => {
    const other = secondInstance();
    try {
      await Promise.all(
        Array.from({ length: 30 }, (_, i) =>
          (i % 2 ? other : store).transaction((tx) => tx.audit({ userId: `u${i}`, event: 'PARSE_REQUEST' })),
        ),
      );
      const rows = await store.auditRows();
      expect(rows).toHaveLength(30);
      expect(verifyChain(rows).ok).toBe(true);
    } finally {
      await other.close();
    }
  });

  it('lets exactly one of a concurrent confirm and edit win across instances', async () => {
    const [draft] = await createDrafts('alice', [{ fields: ORDER, rawSymbol: 'AAPL' }]);
    const other = secondInstance();
    try {
      const confirm = confirmDraft('alice', draft!.id, draft!.version);
      setStore(other);
      const edit = editDraft('alice', draft!.id, draft!.version, { quantity: 200 });
      setStore(store);
      const results = await Promise.allSettled([confirm, edit]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    } finally {
      setStore(store);
      await other.close();
    }
  });

  it('stores only a hash of each session id', async () => {
    const s = await createSession('alice', 'authenticated');
    const raw = JSON.stringify((await store.pool.query('SELECT * FROM sessions')).rows);
    expect(raw).not.toContain(s.id);
    expect(await store.sessions.get(s.id)).toMatchObject({ userId: 'alice', stage: 'authenticated' });
  });

  it('applies migrations once; a second run is a no-op', async () => {
    expect(await prepareStore(store)).toEqual([]);
    expect((await store.pool.query('SELECT id FROM schema_migrations')).rows).toEqual(MIGRATIONS.map((m) => ({ id: m.id })));
  });
});
