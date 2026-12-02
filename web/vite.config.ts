import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * The frontend lives in `web/` and is built into `dist/web`, which the Express
 * server serves when present. During development Vite proxies `/api` to the
 * server so both can run side by side.
 *
 * `host`/`allowedHosts` are set for remote viewers: VS Code Live Share (and
 * ngrok/Cloudflare tunnels) load the page over an HTTPS relay whose hostname is
 * not `localhost`, which Vite's DNS-rebinding guard rejects by default with
 * "Blocked request. This host is not allowed."
 */
export default defineConfig({
  root: __dirname,
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    strictPort: true,
    allowedHosts: true,
    proxy: {
      '/api': {
        // 127.0.0.1 rather than "localhost": the proxy is server-side on this
        // machine, and this avoids Node resolving to ::1 while Express listens
        // on IPv4 only.
        target: `http://127.0.0.1:${process.env.PORT ?? 8787}`,
        changeOrigin: true,
      },
    },
  },
  preview: {
    host: true,
    port: 4173,
    allowedHosts: true,
  },
  build: {
    outDir: path.resolve(__dirname, '..', 'dist', 'web'),
    emptyOutDir: true,
  },
});
