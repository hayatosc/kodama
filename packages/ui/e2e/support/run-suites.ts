import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const uiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const args = process.argv.slice(2)
const suites = args.filter((arg) => !arg.startsWith('--shard='))
const shard = args.filter((arg) => arg.startsWith('--shard='))
if (suites.length === 0) {
  console.error(
    'usage: node --experimental-strip-types e2e/support/run-suites.ts [--shard=<i>/<n>] <suite> [suite ...]',
  )
  process.exit(2)
}

for (const suite of suites) {
  console.log(`\n=== e2e suite: ${suite} ===`)
  const result = spawnSync(
    'pnpm',
    ['exec', 'playwright', 'test', '-c', 'playwright.config.ts', ...shard],
    {
      cwd: uiDir,
      stdio: 'inherit',
      env: { ...process.env, KODAMA_E2E_SUITE: suite },
    },
  )
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
