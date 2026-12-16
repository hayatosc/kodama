/**
 * Regenerates Quint ITF traces and checks the committed replay files.
 *
 * `quint run --out-itf --mbt` records the action and the state after each step.
 * Replay tests perform those actions on the real code. Set `UPDATE_ITF=1` to
 * rewrite the files after an intentional model change.
 *
 * @module
 */
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vite-plus/test'
import { readItf, readReplayTraces } from './itf.ts'
import type { ItfTrace } from './itf.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../../..')
const quint = join(root, 'node_modules/.bin/quint')
const traces = join(dirname(fileURLToPath(import.meta.url)), 'itf-traces')

/** Seeds 1 through `count`, inclusive. */
function seeds(count: number): number[] {
  return Array.from({ length: count }, (_, index) => index + 1)
}

const models: {
  name: string
  spec: string
  main: string
  seeds: number[]
  noInvariant?: boolean
}[] = [
  {
    name: 'oauth-scope',
    spec: 'tools/formal/oauth-scope/scope.qnt',
    main: 'oauth_scope',
    seeds: seeds(16),
  },
  {
    name: 'oauth-scope-historical',
    spec: 'tools/formal/oauth-scope/scope.qnt',
    main: 'oauth_scope_historical',
    seeds: seeds(16),
    // The historical module violates its invariant; the trace is still the execution.
    noInvariant: true,
  },
  {
    name: 'oauth-refresh',
    spec: 'tools/formal/oauth-refresh/refresh.qnt',
    main: 'oauth_refresh',
    seeds: seeds(16),
  },
  {
    name: 'oauth-callback',
    spec: 'tools/formal/oauth-callback/callback.qnt',
    main: 'oauth_callback',
    // Seed 32 is the first whose trace posts the code and completes.
    seeds: [...seeds(16), 32],
  },
  {
    name: 'subscription-login',
    spec: 'tools/formal/subscription-login/login.qnt',
    main: 'subscription_login',
    seeds: seeds(16),
  },
  {
    name: 'subscription-login-historical',
    spec: 'tools/formal/subscription-login/login.qnt',
    main: 'subscription_login_historical',
    seeds: seeds(16),
    // The historical module violates its invariants; the trace is still the execution.
    noInvariant: true,
  },
  {
    name: 'approval',
    spec: 'tools/formal/approval/approval.qnt',
    main: 'approval',
    seeds: seeds(16),
  },
  {
    name: 'alarm',
    spec: 'tools/formal/alarm/alarm.qnt',
    main: 'alarm',
    seeds: seeds(16),
  },
  {
    name: 'mcp-call',
    spec: 'tools/formal/mcp-call/call.qnt',
    main: 'mcp_call',
    seeds: seeds(16),
  },
]

/**
 * Runs `fn` over `items` with at most `limit` calls in flight, preserving order.
 * Each ITF seed is a separate Quint process. Startup, not the simulator, is the
 * cost, and the seeds do not share files.
 */
async function mapPool<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = []
  let next = 0
  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next
      next += 1
      const item = items[index]
      if (item === undefined) return
      results[index] = await fn(item)
    }
  }
  const workers = Math.min(Math.max(1, limit), items.length)
  await Promise.all(Array.from({ length: workers }, () => worker()))
  return results
}

function quintTrace(
  model: (typeof models)[number],
  seed: number,
  directory: string,
): Promise<ItfTrace> {
  const pattern = join(directory, `${seed}_{seq}.itf.json`)
  const args = [
    'run',
    model.spec,
    '--main',
    model.main,
    '--backend',
    'rust',
    '--max-steps',
    '12',
    '--seed',
    String(seed),
    '--n-traces',
    '1',
    '--mbt',
    '--out-itf',
    pattern,
    '--verbosity',
    '0',
    ...(model.noInvariant ? ['--no-invariant'] : []),
  ]
  return new Promise((resolve, reject) => {
    execFile(quint, args, { cwd: root, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) {
        const detail = `${stdout}${stderr}`.trim()
        reject(new Error(detail.length > 0 ? detail : error.message))
        return
      }
      try {
        const file = readFileSync(join(directory, `${seed}_0.itf.json`), 'utf8')
        const document: unknown = JSON.parse(file)
        resolve({ seed, steps: readItf(document) })
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught)
        reject(new Error(`quint trace seed ${seed}: ${message}`))
      }
    })
  })
}

async function generate(model: (typeof models)[number]): Promise<ItfTrace[]> {
  const directory = mkdtempSync(join(tmpdir(), 'kodama-itf-'))
  return mapPool(model.seeds, availableParallelism(), (seed) => quintTrace(model, seed, directory))
}

describe('Quint ITF traces', () => {
  for (const model of models) {
    it(`matches the committed ${model.name} traces`, async () => {
      const generated = await generate(model)
      const path = join(traces, `${model.name}.json`)
      if (process.env.UPDATE_ITF === '1') {
        writeFileSync(path, `${JSON.stringify(generated, null, 2)}\n`)
        return
      }
      const committed: unknown = JSON.parse(readFileSync(path, 'utf8'))
      expect(generated).toEqual(readReplayTraces(committed))
    }, 60_000)
  }
})
