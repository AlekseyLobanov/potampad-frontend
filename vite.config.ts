import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';

export default defineConfig({
  plugins: [svelte()],
  // The administration dashboard is lazy-loaded. Pre-bundle its chart
  // dependency so the first visit cannot trigger a dependency reload.
  optimizeDeps: { include: ['uplot'] },
  test: {
    coverage: {
      include: ['src/**/*.ts', 'src/**/*.svelte'],
      reporter: ['text-summary', 'lcov'],
      thresholds: { lines: 38, branches: 34, functions: 39, statements: 36 },
    },
  },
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
