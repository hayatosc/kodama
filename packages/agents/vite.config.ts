import { cloudflare } from '@cloudflare/vite-plugin'
import reylo from 'reylo/vite'
import { defineConfig, lazyPlugins } from 'vite-plus'

export default defineConfig({
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  plugins: lazyPlugins(() => [
    reylo(),
    cloudflare({
      ...(process.env.KODAMA_E2E_PERSIST_PATH
        ? { persistState: { path: process.env.KODAMA_E2E_PERSIST_PATH } }
        : {}),
      experimental: { newConfig: { cfBuildOutput: true } },
    }),
  ]),
})
