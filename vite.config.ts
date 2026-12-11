import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// Static SPA. Only VITE_* public values are ever inlined into the bundle;
// secrets (service_role, DB password) must never reach this file or the client.
export default defineConfig({
  plugins: [react()],
  // Loopback by name resolves through /etc/hosts; explicit IP keeps dev/test
  // startup working in minimal containers that have no hosts file.
  server: { host: '127.0.0.1' },
  preview: { host: '127.0.0.1' },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    css: false,
    include: ['src/**/*.test.{ts,tsx}', 'tests/unit/**/*.test.{ts,tsx}'],
  },
})
