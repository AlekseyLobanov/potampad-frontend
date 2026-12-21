import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

export default defineConfig({
  plugins: [svelte()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: process.env.POTAMPAD_BACKEND_URL || 'http://127.0.0.1:8080',
        ws: true,
      },
      '/healthz': {
        target: process.env.POTAMPAD_BACKEND_URL || 'http://127.0.0.1:8080',
      },
    },
  },
});
