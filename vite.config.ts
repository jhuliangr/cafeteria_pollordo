import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const target = process.env.VITE_PROXY_TARGET ?? 'http://localhost:8080';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target,
        changeOrigin: true,
        // When the target is the redirect load balancer (load-balancer/), it
        // answers 302/307 with the chosen instance in Location. The Payments
        // service has no CORS (and we can't add it — professor's repo), so the
        // browser cannot follow that redirect cross-origin itself; instead the
        // dev proxy follows it server-side (307 preserves POST method + body)
        // and the browser only ever sees same-origin /api responses.
        followRedirects: true,
      },
    },
  },
});
