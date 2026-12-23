import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Opt-in local HTTPS (S4.6), so development matches the hosted https:// origin.
 * Set both to mkcert-made files (see docs/deploy-render.md, "Local HTTPS");
 * relative paths are from the repository root:
 *   VITE_HTTPS_CERT=certs/localhost.pem VITE_HTTPS_KEY=certs/localhost-key.pem npm run dev:client
 * Unset (the default, and in Playwright): plain http://localhost:3000.
 */
function httpsOption(): { cert: Buffer; key: Buffer } | undefined {
  const cert = process.env['VITE_HTTPS_CERT'];
  const key = process.env['VITE_HTTPS_KEY'];
  if (!cert || !key) return undefined;
  const fromRoot = (p: string) =>
    readFileSync(fileURLToPath(new URL(p, new URL('../', import.meta.url))));
  return { cert: fromRoot(cert), key: fromRoot(key) };
}

const https = httpsOption();

export default defineConfig({
  plugins: [react()],
  server: {
    port: 3000,
    ...(https ? { https } : {}),
    proxy: {
      '/api': 'http://localhost:3001',
    },
  },
});
