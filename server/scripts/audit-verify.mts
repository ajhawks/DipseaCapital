/**
 * Verify the audit hash chain in the database.
 *
 * Usage: npm run audit:verify          (reads DATABASE_URL from the root .env or the environment)
 * Exit code 0 = chain intact, 1 = tampered or unreadable.
 */
import { config } from 'dotenv';
import { verifyChain } from '../src/services/audit/chain.js';
import { PgStore } from '../src/services/store/store.js';

config({ path: new URL('../../.env', import.meta.url).pathname });
const url = process.env['DATABASE_URL'];
if (!url) {
  console.error('Cannot verify: DATABASE_URL is not set.');
  process.exit(1);
}
const store = new PgStore({ connectionString: url, ssl: process.env['DATABASE_SSL'] === 'true' });
try {
  const result = verifyChain(await store.auditRows());
  console.log(JSON.stringify(result));
  process.exitCode = result.ok ? 0 : 1;
} catch (err) {
  console.error(`Cannot verify: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await store.close();
}
