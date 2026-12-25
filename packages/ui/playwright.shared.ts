import path from 'node:path'
import { defineConfig, devices, type PlaywrightTestConfig } from '@playwright/test'

export interface StackPorts {
  uiPort: number
  agentsPort: number
  fakePort: number
  testMatch: string
  agentsDown?: boolean
  env?: Record<string, string>
}

export function stackConfig(suite: string, ports: StackPorts): PlaywrightTestConfig {
  const results = path.resolve(import.meta.dirname, 'test-results')
  const stateRoot = path.join(results, `.stack-state-${suite}`)
  const registryPath = path.join(stateRoot, 'registry')
  process.env.MINIFLARE_REGISTRY_PATH = registryPath
  process.env.WRANGLER_REGISTRY_PATH = registryPath
  process.env.KODAMA_E2E_FAKE_PORT = String(ports.fakePort)
  process.env.KODAMA_E2E_STATE_ROOT = stateRoot
  process.env.KODAMA_E2E_UI_PORT = String(ports.uiPort)
  process.env.KODAMA_E2E_AGENTS_PORT = String(ports.agentsPort)
  const stackEnv = {
    MINIFLARE_REGISTRY_PATH: registryPath,
    WRANGLER_REGISTRY_PATH: registryPath,
    KODAMA_E2E_STATE_ROOT: stateRoot,
    KODAMA_E2E_UI_PORT: String(ports.uiPort),
    KODAMA_E2E_AGENTS_PORT: String(ports.agentsPort),
    KODAMA_E2E_FAKE_PORT: String(ports.fakePort),
    ...(ports.agentsDown ? { KODAMA_E2E_AGENTS_DOWN: '1' } : {}),
    ...ports.env,
  }
  return defineConfig({
    testDir: './e2e/suites',
    outputDir: path.join(results, suite),
    testMatch: ports.testMatch,
    fullyParallel: false,
    workers: 1,
    forbidOnly: !!process.env.CI,
    retries: 0,
    reporter: process.env.CI ? 'github' : 'list',
    timeout: 300_000,
    expect: { timeout: 15_000 },
    use: {
      baseURL: `http://127.0.0.1:${ports.uiPort}`,
      actionTimeout: 30_000,
      navigationTimeout: 60_000,
      trace: 'retain-on-failure',
      screenshot: 'only-on-failure',
    },
    projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
    webServer: {
      command: 'node --experimental-strip-types e2e/support/serve-stack.ts',
      cwd: '.',
      wait: { stdout: /E2E_STACK_READY/ },
      timeout: 600_000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 15_000 },
      env: stackEnv,
    },
  })
}
