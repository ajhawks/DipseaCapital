import { existsSync } from 'node:fs';
import path from 'node:path';
import express, { Router, type RequestHandler } from 'express';
import type { ApiError } from '@silexx/shared';

/**
 * Serving the built client from Express (S4.6), so one hosted service is one
 * origin: the page, the API and the session cookies all share an address.
 *
 * Only used in production (or when CLIENT_DIST_DIR is set). In development the
 * Vite dev server serves the client and proxies /api here.
 */

/**
 * The page's Content-Security-Policy. The API keeps its stricter `default-src 'none'`.
 * - scripts and styles: only this origin (Vite emits files, no inline script);
 *   plus Google Fonts' stylesheet and font files, which index.html loads
 * - images: this origin and data: (the authenticator QR code is a data URL)
 * - connect: this origin only (the API)
 */
export const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com',
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/** Where the built client is, or undefined when this process should not serve it. */
export function clientDistDir(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const configured = env['CLIENT_DIST_DIR'];
  if (configured) return path.resolve(configured);
  if (env['NODE_ENV'] !== 'production') return undefined;
  // `node server/dist/index.js` from the repo root (the Docker image), or `npm start` in server/.
  return ['client/dist', '../client/dist']
    .map((d) => path.resolve(d))
    .find((d) => existsSync(path.join(d, 'index.html')));
}

const pageHeaders: RequestHandler = (_req, res, next): void => {
  res.setHeader('Content-Security-Policy', PAGE_CSP);
  next();
};

/**
 * Static files + SPA fallback. Unknown /api paths get a JSON 404, never the page.
 * Mount after the API routes.
 */
export function serveClient(dir: string): Router {
  const router = Router();
  const indexHtml = path.join(dir, 'index.html');

  router.use('/api', (_req, res) => {
    const body: ApiError = { error: 'Not found.', code: 'NOT_FOUND' };
    res.status(404).json(body);
  });

  router.use(pageHeaders);
  router.use(
    express.static(dir, {
      index: false,
      setHeaders: (res, filePath) => {
        // Vite fingerprints everything under assets/, so it can be cached for good.
        // Everything else (index.html) is revalidated so a deploy shows up at once.
        res.setHeader(
          'Cache-Control',
          filePath.includes(`${path.sep}assets${path.sep}`)
            ? 'public, max-age=31536000, immutable'
            : 'no-cache',
        );
      },
    }),
  );

  // Any other GET is a client-side route: send the app shell.
  router.get('*', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexHtml, (err) => {
      if (err) next(err);
    });
  });

  return router;
}
