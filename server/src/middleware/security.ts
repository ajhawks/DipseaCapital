import type { RequestHandler } from 'express';
import type { ApiError } from '@silexx/shared';

/** Response headers for a JSON-only API: nothing may be framed, sniffed, cached or executed. */
export const securityHeaders: RequestHandler = (_req, res, next): void => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cache-Control', 'no-store');
  if (process.env['NODE_ENV'] === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
};

const allowedOrigins = (): Set<string> =>
  new Set(
    (process.env['ALLOWED_ORIGINS'] ?? 'http://localhost:3000')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
  );

/**
 * Cross-site request forgery guard, on top of SameSite=Strict cookies: a browser
 * always sends Origin on a cross-site POST/PATCH, so a foreign Origin is refused.
 */
export const originCheck: RequestHandler = (req, res, next): void => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const origin = req.headers.origin;
  if (origin !== undefined && !allowedOrigins().has(origin)) {
    const body: ApiError = { error: 'Request origin not allowed.', code: 'FORBIDDEN_ORIGIN' };
    res.status(403).json(body);
    return;
  }
  next();
};
