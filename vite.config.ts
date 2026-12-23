import process from 'node:process'
import react from '@vitejs/plugin-react'
import { loadEnv, type Plugin } from 'vite'
import { defineConfig } from 'vitest/config'
import { inspectPublicEnv } from './src/lib/envPolicy'

/**
 * Pre-build guard: every `VITE_*` value that Vite would inline into the static
 * bundle is checked before the build starts. Supabase secret keys, JWT keys,
 * `service_role` strings and private key blocks fail the build instead of
 * shipping, and the publishable key must use the `sb_publishable_…` shape.
 *
 * The runtime check in `src/lib/env.ts` cannot protect a key that is already
 * inlined, so this runs first. Only key names and reason labels are printed —
 * never the value.
 */
function publicEnvSecretGuard(): Plugin {
  let root = process.cwd()
  let mode = 'production'
  let command: 'build' | 'serve' = 'build'

  return {
    name: 'aurora-public-env-secret-guard',
    configResolved(config) {
      root = config.root
      mode = config.mode
      command = config.command
    },
    buildStart() {
      if (command !== 'build') return
      const fromFiles = loadEnv(mode, root, 'VITE_')
      const problems = inspectPublicEnv({ ...process.env, ...fromFiles })
      if (problems.length === 0) return

      const lines = problems.map((problem) => {
        const kind = problem.reason === 'secret' ? 'SECRET' : 'INVALID'
        return `  - ${kind} ${problem.key}: ${problem.detail}`
      })
      throw new Error(
        [
          'Public env check failed — the build was stopped before bundling.',
          'Only the VITE_SUPABASE_URL / VITE_ENTRIES_SUPABASE_URL addresses and sb_publishable_ keys may reach the browser.',
          ...lines,
          'Fix .env (see .env.example) and docs/DECISIONS.md D-018.',
        ].join('\n'),
      )
    },
  }
}

// Static SPA. Only VITE_* public values are ever inlined into the bundle;
// secrets (service_role, DB password) must never reach this file or the client.
export default defineConfig({
  plugins: [react(), publicEnvSecretGuard()],
  // Loopback by name resolves through /etc/hosts; explicit IP keeps dev/test
  // startup working in minimal containers that have no hosts file.
  server: { host: '127.0.0.1' },
  preview: { host: '127.0.0.1' },
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        // One 650kB entry chunk made the P6 build print a size warning and made
        // every route wait for all of it. Vendor groups are split by package so
        // the vendor cache survives an app change and each chunk stays small
        // enough that the warning is gone rather than silenced.
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return undefined
          if (id.includes('@supabase') || id.includes('/ws/')) return 'vendor-supabase'
          if (id.includes('react-dom') || id.includes('react-router') || id.includes('/scheduler/')) return 'vendor-react'
          if (id.includes('/react/')) return 'vendor-react'
          return 'vendor'
        },
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    css: false,
    include: ['src/**/*.test.{ts,tsx}', 'tests/unit/**/*.test.{ts,tsx}', 'tests/integration/**/*.test.{ts,tsx}'],
  },
})
