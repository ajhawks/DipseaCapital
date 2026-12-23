/**
 * Admin tool for sign-in accounts (there is no self-sign-up).
 *
 * Usage (from server/):
 *   npm run user -- create <username>      # prompts for the password, hidden
 *   npm run user -- reset-mfa <username>   # user re-enrolls an authenticator at next sign-in
 *   npm run user -- unlock <username>      # lift a lockout early
 *
 * Uses the same database as the server (DATABASE_URL) and is safe to run while
 * the server is up. Every change is written to the audit log as "admin-cli".
 */
import { createInterface } from 'node:readline';
import { config } from 'dotenv';
import { AuthError, createUser, resetMfa, unlockUser } from '../src/services/auth/authService.js';
import { getStore, MemoryStore, prepareStore } from '../src/services/store/store.js';

config({ path: new URL('../../.env', import.meta.url).pathname });
if (getStore() instanceof MemoryStore) {
  console.error('✗ DATABASE_URL is not set, so there is no database to change.');
  process.exit(1);
}
await prepareStore();

/** Read a line without echoing it to the terminal. */
function askHidden(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const write = (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput;
    (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => {
      if (s.startsWith(prompt)) write.call(rl, prompt);
    };
    rl.question(prompt, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

const [command, username] = process.argv.slice(2);
const BY = 'admin-cli';

try {
  if (command === 'create' && username) {
    const password = await askHidden('Password (min 12 chars): ');
    if (password !== (await askHidden('Repeat password: '))) throw new AuthError(400, 'INVALID_REQUEST', 'Passwords do not match.');
    await createUser(username, password, BY);
    console.log(`✓ Created "${username.toLowerCase()}". They scan an authenticator QR code at first sign-in.`);
  } else if (command === 'reset-mfa' && username) {
    await resetMfa(username, BY);
    console.log(`✓ Authenticator reset for "${username.toLowerCase()}".`);
  } else if (command === 'unlock' && username) {
    await unlockUser(username, BY);
    console.log(`✓ Unlocked "${username.toLowerCase()}".`);
  } else {
    console.log('Usage: npm run user -- <create|reset-mfa|unlock> <username>');
    process.exitCode = 1;
  }
} catch (err) {
  console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await getStore().close();
}
