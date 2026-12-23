import { createHash } from 'node:crypto';
import pg from 'pg';
import { buildRow, type AuditData, type AuditEvent, type AuditRow } from '../audit/chain.js';
import type { HandoffAttemptRecord, HandoffAttemptRepo, KillSwitch, OAuthStateRecord, OAuthStateRepo, SessionRecord, SessionRepo, SessionStage, Store, StoredDraft, StoredUser, Tx } from './types.js';

/**
 * PostgreSQL store (S1.7, D3a).
 *
 * Each transaction is a real BEGIN…COMMIT that first takes one transaction-scoped
 * advisory lock, so transactions run one at a time across every server
 * instance and the admin CLI. That keeps the version compare-and-set and the
 * audit hash chain race-free. A throw anywhere rolls back the draft change and
 * its audit row together (R-ATOMIC).
 */

/** Arbitrary constant shared by every process that writes this database. */
const TX_LOCK = 724_310;

const hashSessionId = (id: string): string => createHash('sha256').update(id).digest('hex');

interface AuditDbRow {
  seq: string;
  at: string;
  user_id: string;
  event: string;
  draft_id: string | null;
  data: AuditData;
  prev_hash: string;
  hash: string;
}

function toAuditRow(r: AuditDbRow): AuditRow {
  return {
    seq: Number(r.seq),
    at: r.at,
    userId: r.user_id,
    event: r.event as AuditEvent,
    ...(r.draft_id !== null ? { draftId: r.draft_id } : {}),
    data: r.data,
    prevHash: r.prev_hash,
    hash: r.hash,
  };
}

export interface PgStoreOptions {
  connectionString: string;
  /** Postgres schema to use (tests isolate themselves in a throwaway schema). */
  schema?: string;
  ssl?: boolean;
}

export class PgStore implements Store {
  readonly pool: pg.Pool;
  failNextAudit = false;

  constructor(opts: PgStoreOptions) {
    if (opts.schema !== undefined && !/^[a-z_][a-z0-9_]*$/.test(opts.schema)) throw new Error('invalid schema name');
    this.pool = new pg.Pool({
      connectionString: opts.connectionString,
      max: 10,
      ...(opts.ssl ? { ssl: { rejectUnauthorized: true } } : {}),
      ...(opts.schema !== undefined ? { options: `-c search_path=${opts.schema}` } : {}),
    });
  }

  async transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1)', [TX_LOCK]);
      let last: { seq: number; hash: string } | undefined | null = null; // null = not loaded yet
      const q = <R extends pg.QueryResultRow>(text: string, values?: unknown[]) => client.query<R>(text, values);

      const tx: Tx = {
        getDraft: async (id) => {
          const r = await q<{ doc: StoredDraft }>('SELECT doc FROM drafts WHERE id = $1', [id]);
          return r.rows[0]?.doc;
        },
        listDrafts: async (f = {}) => {
          const where: string[] = [];
          const vals: unknown[] = [];
          const add = (sql: string, v: unknown) => {
            vals.push(v);
            where.push(sql.replace('?', `$${vals.length}`));
          };
          if (f.userId !== undefined) add('user_id = ?', f.userId);
          if (f.contentHash !== undefined) add('content_hash = ?', f.contentHash);
          if (f.handoffState !== undefined) add('handoff_state = ?', f.handoffState);
          if (f.notState !== undefined) add('state <> ?', f.notState);
          if (f.updatedSince !== undefined) add('updated_at >= ?', f.updatedSince);
          const r = await q<{ doc: StoredDraft }>(
            `SELECT doc FROM drafts ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at, id`,
            vals,
          );
          return r.rows.map((row) => row.doc);
        },
        putDraft: async (d) => {
          await q(
            `INSERT INTO drafts (id, user_id, state, handoff_state, content_hash, updated_at, doc)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (id) DO UPDATE SET user_id = $2, state = $3, handoff_state = $4,
               content_hash = $5, updated_at = $6, doc = $7`,
            [d.id, d.userId, d.state, d.handoff.state, d.contentHash, d.updatedAt, JSON.stringify(d)],
          );
        },
        getUser: async (id) => {
          const r = await q<{ doc: StoredUser }>('SELECT doc FROM users WHERE id = $1', [id]);
          return r.rows[0]?.doc;
        },
        putUser: async (u) => {
          await q(
            'INSERT INTO users (id, doc) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET doc = $2',
            [u.id, JSON.stringify(u)],
          );
        },
        audit: async (entry) => {
          if (this.failNextAudit) {
            this.failNextAudit = false;
            throw new Error('audit append failed (injected)');
          }
          if (last === null) {
            const r = await q<{ seq: string; hash: string }>('SELECT seq, hash FROM audit_log ORDER BY seq DESC LIMIT 1');
            const top = r.rows[0];
            last = top ? { seq: Number(top.seq), hash: top.hash } : undefined;
          }
          const row = buildRow(last, entry, new Date().toISOString());
          await q(
            `INSERT INTO audit_log (seq, at, user_id, event, draft_id, data, prev_hash, hash)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [row.seq, row.at, row.userId, row.event, row.draftId ?? null, JSON.stringify(row.data), row.prevHash, row.hash],
          );
          last = { seq: row.seq, hash: row.hash };
          return row;
        },
        getKillSwitch: async () => {
          const r = await q<{ doc: KillSwitch }>('SELECT doc FROM kill_switch WHERE id = 1');
          return r.rows[0]?.doc ?? { tripped: false };
        },
        setKillSwitch: async (k) => {
          await q('UPDATE kill_switch SET doc = $1 WHERE id = 1', [JSON.stringify(k)]);
        },
        now: () => new Date().toISOString(),
      };

      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async auditRows(): Promise<AuditRow[]> {
    const r = await this.pool.query<AuditDbRow>('SELECT * FROM audit_log ORDER BY seq');
    return r.rows.map(toAuditRow);
  }

  readonly sessions: SessionRepo = {
    create: async (s) => {
      await this.pool.query(
        'INSERT INTO sessions (id_hash, user_id, stage, created_at, last_seen_at) VALUES ($1, $2, $3, $4, $5)',
        [hashSessionId(s.id), s.userId, s.stage, s.createdAt, s.lastSeenAt],
      );
    },
    get: async (id) => {
      const r = await this.pool.query<{ user_id: string; stage: SessionStage; created_at: string; last_seen_at: string }>(
        'SELECT user_id, stage, created_at, last_seen_at FROM sessions WHERE id_hash = $1',
        [hashSessionId(id)],
      );
      const row = r.rows[0];
      if (!row) return undefined;
      const s: SessionRecord = {
        id,
        userId: row.user_id,
        stage: row.stage,
        createdAt: Number(row.created_at),
        lastSeenAt: Number(row.last_seen_at),
      };
      return s;
    },
    touch: async (id, lastSeenAt) => {
      await this.pool.query('UPDATE sessions SET last_seen_at = $2 WHERE id_hash = $1', [hashSessionId(id), lastSeenAt]);
    },
    delete: async (id) => {
      await this.pool.query('DELETE FROM sessions WHERE id_hash = $1', [hashSessionId(id)]);
    },
    deleteForUser: async (userId) => {
      await this.pool.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
    },
  };

  readonly handoffAttempts: HandoffAttemptRepo = {
    get: async (key) => {
      const r = await this.pool.query<{ doc: HandoffAttemptRecord }>('SELECT doc FROM handoff_attempts WHERE idempotency_key = $1', [key]);
      return r.rows[0]?.doc;
    },
    put: async (key, record) => {
      await this.pool.query(
        `INSERT INTO handoff_attempts (idempotency_key, doc, updated_at) VALUES ($1, $2, now())
         ON CONFLICT (idempotency_key) DO UPDATE SET doc = $2, updated_at = now()`,
        [key, JSON.stringify(record)],
      );
    },
  };

  readonly oauthStates: OAuthStateRepo = {
    put: async (id, record) => {
      await this.pool.query('INSERT INTO oauth_states (id_hash, doc, created_at) VALUES ($1, $2, $3)', [
        hashSessionId(id),
        JSON.stringify(record),
        record.createdAt,
      ]);
    },
    take: async (id) => {
      const r = await this.pool.query<{ doc: OAuthStateRecord }>('DELETE FROM oauth_states WHERE id_hash = $1 RETURNING doc', [hashSessionId(id)]);
      return r.rows[0]?.doc;
    },
  };

  async listUsers(): Promise<StoredUser[]> {
    const r = await this.pool.query<{ doc: StoredUser }>('SELECT doc FROM users ORDER BY id');
    return r.rows.map((row) => row.doc);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
