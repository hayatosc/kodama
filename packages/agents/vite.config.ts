/**
 * Vite configuration of the local Worker (`pnpm dev:agents`).
 *
 * @module
 */
import { cloudflare } from '@cloudflare/vite-plugin'
import reylo from 'reylo/vite'
import { defineConfig, lazyPlugins } from 'vite-plus'

export default defineConfig({
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  plugins: lazyPlugins(() => [
    reylo(),
    cloudflare({
      // Browser e2e runs set KODAMA_E2E_PERSIST_PATH so the dev servers never touch the
      // developer's own local state; normal dev keeps the default .wrangler/state.
      ...(process.env.KODAMA_E2E_PERSIST_PATH
        ? { persistState: { path: process.env.KODAMA_E2E_PERSIST_PATH } }
        : {}),
      experimental: { newConfig: { cfBuildOutput: true } },
    }),
  ]),
})
