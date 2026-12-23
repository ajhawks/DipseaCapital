import { config } from 'dotenv';
config({ path: new URL('../../.env', import.meta.url).pathname });
import { createApp } from './app.js';
import { blockedReason, sweepInProgress } from './services/handoff/handoffService.js';
import { silexxStartupSummary } from './services/handoff/silexx/index.js';
import { getStore, MemoryStore, prepareStore } from './services/store/store.js';

const app = createApp();
const PORT = process.env['PORT'] ? parseInt(process.env['PORT'], 10) : 3001;

// Schema first: migrations are versioned and safe to run on every start.
const applied = await prepareStore();
// eslint-disable-next-line no-console
console.log(JSON.stringify({ event: 'store_ready', backend: getStore() instanceof MemoryStore ? 'memory' : 'postgres', migrationsApplied: applied }));
if (getStore() instanceof MemoryStore) {
  // eslint-disable-next-line no-console
  console.warn(JSON.stringify({ event: 'store_warning', message: 'DATABASE_URL not set: in-memory store, nothing survives a restart.' }));
}

// Anything a crash left mid-handoff becomes `uncertain` before we serve traffic. Never re-sent.
const swept = await sweepInProgress();
if (swept > 0) {
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ event: 'handoff_sweep', movedToUncertain: swept }));
}

// Silexx adapter status: mode and host class only, never credentials or host names.
// A refused configuration (missing credentials, locked live mode, disallowed host)
// is reported here and leaves handoff disabled.
const silexx = silexxStartupSummary(blockedReason);
// eslint-disable-next-line no-console
(silexx['event'] === 'silexx_adapter_refused' ? console.error : console.log)(JSON.stringify(silexx));

const server = app.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ event: 'server_start', port: PORT }));
});

// Graceful shutdown on SIGTERM (container orchestrators send this before killing)
process.on('SIGTERM', () => {
  server.close(() => {
    void getStore()
      .close()
      .finally(() => {
        // eslint-disable-next-line no-console
        console.log(JSON.stringify({ event: 'server_stop', reason: 'SIGTERM' }));
        process.exit(0);
      });
  });
});

export { app };
