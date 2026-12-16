import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev server (:3000) proxies /api to the backend (:3001).
// `vite preview` (production mode) inherits server.proxy, so the built app
// works the same way on :3000. The backend also serves web/dist on :3001
// as a fallback.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 3000,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:3001',
    },
  },
  preview: {
    port: 3000,
    strictPort: true,
  },
});
