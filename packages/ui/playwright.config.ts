/**
 * Browser end-to-end config for the installation journey: Playwright drives a real Chromium
 * against the real UI and agents dev servers, started in registration order by
 * `e2e/serve-stack.ts`. Unless `KODAMA_E2E_OPENAI_KEY` is set, model calls go to a local fake
 * provider; with the env key the real OpenAI API is used instead.
 *
 * @module
 */
import path from 'node:path'
import { defineConfig, devices } from '@playwright/test'

const uiPort = 5174
const agentsPort = 5187
const fakePort = 4010
const stateRoot = path.resolve(import.meta.dirname, 'test-results', '.stack-state')
const registryPath = path.join(stateRoot, 'registry')
process.env.MINIFLARE_REGISTRY_PATH = registryPath
process.env.WRANGLER_REGISTRY_PATH = registryPath
process.env.KODAMA_E2E_FAKE_PORT = String(fakePort)
process.env.KODAMA_E2E_STATE_ROOT = stateRoot
process.env.KODAMA_E2E_UI_PORT = String(uiPort)
process.env.KODAMA_E2E_AGENTS_PORT = String(agentsPort)

const stackEnv = {
  MINIFLARE_REGISTRY_PATH: registryPath,
  WRANGLER_REGISTRY_PATH: registryPath,
  KODAMA_E2E_STATE_ROOT: stateRoot,
  KODAMA_E2E_UI_PORT: String(uiPort),
  KODAMA_E2E_AGENTS_PORT: String(agentsPort),
  KODAMA_E2E_FAKE_PORT: String(fakePort),
}

export default defineConfig({
  testDir: './e2e',
  testMatch: 'installation.spec.ts',
  // One installation journey drives both servers in order; parallel files would share one database.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? 'github' : 'list',
  timeout: 300_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: `http://127.0.0.1:${uiPort}`,
    actionTimeout: 30_000,
    navigationTimeout: 60_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'node --experimental-strip-types e2e/serve-stack.ts',
    cwd: '.',
    url: `http://127.0.0.1:${uiPort}/`,
    reuseExistingServer: false,
    timeout: 600_000,
    env: stackEnv,
  },
})
