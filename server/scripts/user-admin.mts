/**
 * Admin tool for sign-in accounts (there is no self-sign-up). Accounts are
 * company Google emails; people sign in with Google, then an authenticator code.
 *
 * Usage (from server/, or `npm run user --workspace=server -- …` from the root):
 *   npm run user -- add <email> [--admin]   # allow this person to sign in
 *   npm run user -- list
 *   npm run user -- reset-mfa <email>       # lost phone: re-enroll at next sign-in
 *   npm run user -- unlock <email>          # lift a lockout early
 *   npm run user -- disable <email> | enable <email>
 *
 * Uses the same database as the server (DATABASE_URL) and is safe to run while
 * the server is up, including from Render's shell. Every change is audited as "admin-cli".
 */
import { config } from 'dotenv';
import { addUser, listUsers, resetMfa, setDisabled, unlockUser } from '../src/services/auth/authService.js';
import { getStore, MemoryStore, prepareStore } from '../src/services/store/store.js';

config({ path: new URL('../../.env', import.meta.url).pathname });
if (getStore() instanceof MemoryStore) {
  console.error('✗ DATABASE_URL is not set, so there is no database to change.');
  process.exit(1);
}
await prepareStore();

const [command, email, ...flags] = process.argv.slice(2);
const BY = 'admin-cli';

try {
  if (command === 'add' && email) {
    const u = await addUser(email, flags.includes('--admin'), BY);
    console.log(`✓ Added ${u.email}${u.isAdmin ? ' (admin)' : ''}. They sign in with Google and scan an authenticator QR code the first time.`);
  } else if (command === 'list') {
    for (const u of await listUsers()) {
      const tags = [u.isAdmin && 'admin', !u.enrolled && 'not enrolled', u.locked && 'LOCKED', u.disabled && 'DISABLED'].filter(Boolean);
      console.log(`${u.email}${tags.length ? `  [${tags.join(', ')}]` : ''}`);
    }
  } else if (command === 'reset-mfa' && email) {
    await resetMfa(email, BY);
    console.log(`✓ Authenticator reset for ${email.toLowerCase()}; they'll scan a new QR code at next sign-in.`);
  } else if (command === 'unlock' && email) {
    await unlockUser(email, BY);
    console.log(`✓ Unlocked ${email.toLowerCase()}.`);
  } else if ((command === 'disable' || command === 'enable') && email) {
    await setDisabled(email, command === 'disable', BY);
    console.log(`✓ ${command === 'disable' ? 'Disabled' : 'Enabled'} ${email.toLowerCase()}.`);
  } else {
    console.log('Usage: npm run user -- <add <email> [--admin] | list | reset-mfa <email> | unlock <email> | disable <email> | enable <email>>');
    process.exitCode = 1;
  }
} catch (err) {
  console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await getStore().close();
}
