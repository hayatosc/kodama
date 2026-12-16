/**
 * Runs one or more browser e2e suites in order. Each suite selects its own stack and specs via
 * `KODAMA_E2E_SUITE` (see `playwright.config.ts`), so a comprehensive run is a sequence of
 * isolated Playwright invocations rather than one giant stack. Stops at the first failure.
 *
 * @module
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const uiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const suites = process.argv.slice(2)
if (suites.length === 0) {
  console.error('usage: node --experimental-strip-types e2e/run-suites.ts <suite> [suite ...]')
  process.exit(2)
}

for (const suite of suites) {
  console.log(`\n=== e2e suite: ${suite} ===`)
  const result = spawnSync('pnpm', ['exec', 'playwright', 'test', '-c', 'playwright.config.ts'], {
    cwd: uiDir,
    stdio: 'inherit',
    env: { ...process.env, KODAMA_E2E_SUITE: suite },
  })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
