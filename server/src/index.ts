import { config } from 'dotenv';
config({ path: new URL('../../.env', import.meta.url).pathname });
import { createApp } from './app.js';
import { sweepInProgress } from './services/handoff/handoffService.js';

const app = createApp();
const PORT = process.env['PORT'] ? parseInt(process.env['PORT'], 10) : 3001;

// Anything a crash left mid-handoff becomes `uncertain` before we serve traffic. Never re-sent.
const swept = await sweepInProgress();
if (swept > 0) {
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ event: 'handoff_sweep', movedToUncertain: swept }));
}

const server = app.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ event: 'server_start', port: PORT }));
});

// Graceful shutdown on SIGTERM (container orchestrators send this before killing)
process.on('SIGTERM', () => {
  server.close(() => {
    // eslint-disable-next-line no-console
    console.log(JSON.stringify({ event: 'server_stop', reason: 'SIGTERM' }));
    process.exit(0);
  });
});

export { app };
