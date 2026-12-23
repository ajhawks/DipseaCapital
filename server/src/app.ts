import express from 'express';
import { parseTrustProxy } from './deploy/productionConfig.js';
import { clientDistDir, serveClient } from './deploy/staticClient.js';
import { authMiddleware } from './middleware/auth.js';
import { errorHandler } from './middleware/errorHandler.js';
import { requestLogger } from './middleware/requestLogger.js';
import { originCheck, securityHeaders } from './middleware/security.js';
import adminRouter from './routes/admin.js';
import authRouter from './routes/auth.js';
import healthRouter from './routes/health.js';
import parseRouter from './routes/parse.js';
import draftsRouter from './routes/drafts.js';
import transcribeRouter from './routes/transcribe.js';

/** The HTTP app, without listening, so tests can mount it on a random port. */
export function createApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  // Behind a reverse proxy in deployment; needed for correct client IPs in rate limits and audit.
  // TRUST_PROXY=1 on Render: exactly one hop (its load balancer). See deploy/productionConfig.ts.
  const trustProxy = parseTrustProxy(process.env['TRUST_PROXY']);
  if (trustProxy !== undefined) app.set('trust proxy', trustProxy);

  // Global middleware
  app.use(securityHeaders);
  app.use(express.json({ limit: '16kb' }));
  app.use(requestLogger);
  app.use(originCheck);

  // Routes — health and sign-in are public; everything else requires a signed-in session
  app.use('/api/health', healthRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/parse', authMiddleware, parseRouter);
  // Audio body, in memory only (INV-11); parsed by the route itself, not express.json.
  app.use('/api/transcribe', authMiddleware, transcribeRouter);
  app.use('/api/drafts', authMiddleware, draftsRouter);
  app.use('/api/admin', authMiddleware, adminRouter);

  // Production: the built client from the same origin (S4.6). Dev uses the Vite server.
  const clientDir = clientDistDir();
  if (clientDir) app.use(serveClient(clientDir));

  // Error handler must be registered last
  app.use(errorHandler);
  return app;
}
