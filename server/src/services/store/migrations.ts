import type pg from 'pg';

/**
 * Versioned schema migrations, applied in order and recorded in
 * schema_migrations. Never edit a migration that has shipped; add a new one.
 * Kept as TypeScript strings so they ship inside the build with no file paths
 * to resolve at runtime.
 */
export const MIGRATIONS: readonly { id: string; sql: string }[] = [
  {
    id: '001_init',
    sql: `
      CREATE TABLE drafts (
        id            text PRIMARY KEY,
        user_id       text NOT NULL,
        state         text NOT NULL,
        handoff_state text NOT NULL,
        content_hash  text NOT NULL,
        updated_at    timestamptz NOT NULL,
        doc           jsonb NOT NULL
      );
      CREATE INDEX drafts_user_idx ON drafts (user_id, updated_at);
      CREATE INDEX drafts_handoff_idx ON drafts (handoff_state);

      CREATE TABLE users (
        id         text PRIMARY KEY,
        created_at timestamptz NOT NULL DEFAULT now(),
        doc        jsonb NOT NULL
      );

      CREATE TABLE kill_switch (
        id  int PRIMARY KEY CHECK (id = 1),
        doc jsonb NOT NULL
      );
      INSERT INTO kill_switch (id, doc) VALUES (1, '{"tripped": false}');

      -- Hash-chained audit log. "at" is stored as the exact ISO text that was hashed.
      CREATE TABLE audit_log (
        seq       bigint PRIMARY KEY,
        at        text NOT NULL,
        user_id   text NOT NULL,
        event     text NOT NULL,
        draft_id  text,
        data      jsonb NOT NULL,
        prev_hash text NOT NULL,
        hash      text NOT NULL UNIQUE
      );
      CREATE INDEX audit_draft_idx ON audit_log (draft_id);

      -- Append-only, enforced by the database: UPDATE, DELETE and TRUNCATE all fail.
      CREATE FUNCTION audit_log_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'audit_log is append-only';
      END $$;
      CREATE TRIGGER audit_log_no_change BEFORE UPDATE OR DELETE ON audit_log
        FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();
      CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
        FOR EACH STATEMENT EXECUTE FUNCTION audit_log_append_only();

      -- Only a hash of each session id is stored, so a database leak can't be replayed as live sessions.
      CREATE TABLE sessions (
        id_hash      text PRIMARY KEY,
        user_id      text NOT NULL,
        stage        text NOT NULL,
        created_at   bigint NOT NULL,
        last_seen_at bigint NOT NULL
      );
      CREATE INDEX sessions_user_idx ON sessions (user_id);
    `,
  },
  {
    id: '002_handoff_attempts',
    sql: `
      -- Silexx send context (S5.2a): pre-send order IDs and the returned ticket ID.
      CREATE TABLE handoff_attempts (
        idempotency_key text PRIMARY KEY,
        doc             jsonb NOT NULL,
        updated_at      timestamptz NOT NULL
      );
    `,
  },
  {
    id: '003_google_signin',
    sql: `
      -- Revision 3: Google sign-in replaces passwords. Password-era accounts (dev/test only) can't sign in; remove them.
      DELETE FROM users WHERE NOT (doc ? 'email');
      CREATE TABLE oauth_states (
        id_hash    text PRIMARY KEY,
        doc        jsonb NOT NULL,
        created_at bigint NOT NULL
      );
    `,
  },
];

/** Arbitrary constant: serializes migration runs across instances starting at once. */
const MIGRATION_LOCK = 724_311;

export async function migrate(pool: pg.Pool): Promise<string[]> {
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK]);
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    const done = new Set(
      (await client.query<{ id: string }>('SELECT id FROM schema_migrations')).rows.map((r) => r.id),
    );
    for (const m of MIGRATIONS) {
      if (done.has(m.id)) continue;
      await client.query('BEGIN');
      try {
        await client.query(m.sql);
        await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [m.id]);
        await client.query('COMMIT');
        applied.push(m.id);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
    return applied;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK]).catch(() => undefined);
    client.release();
  }
}
