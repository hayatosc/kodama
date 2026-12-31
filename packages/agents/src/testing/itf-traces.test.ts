import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  type CLIProcedure,
  load,
  parse,
  runSimulator,
  typecheck,
} from '@informalsystems/quint/dist/src/cliCommands.js'
import { describe, expect, it } from 'vite-plus/test'
import { readItf, readReplayTraces } from './itf.ts'
import type { ItfTrace } from './itf.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../../..')
const traces = join(dirname(fileURLToPath(import.meta.url)), 'itf-traces')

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
    noInvariant: true,
  },
  {
    name: 'oauth-refresh',
    spec: 'tools/formal/oauth-refresh/refresh.qnt',
    main: 'oauth_refresh',
    seeds: [...seeds(16), 18, 41, 89, 116, 123, 169, 186],
  },
  {
    name: 'oauth-callback',
    spec: 'tools/formal/oauth-callback/callback.qnt',
    main: 'oauth_callback',
    seeds: [...seeds(16), 25, 30, 49, 51, 61, 91, 224],
  },
  {
    name: 'subscription-login',
    spec: 'tools/formal/subscription-login/login.qnt',
    main: 'subscription_login',
    seeds: [...seeds(16), 22, 25],
  },
  {
    name: 'subscription-login-historical',
    spec: 'tools/formal/subscription-login/login.qnt',
    main: 'subscription_login_historical',
    seeds: [...seeds(16), 22, 25, 305, 1016],
    noInvariant: true,
  },
  {
    name: 'approval',
    spec: 'tools/formal/approval/approval.qnt',
    main: 'approval',
    seeds: [...seeds(16), 17, 20, 212],
  },
  {
    name: 'alarm',
    spec: 'tools/formal/alarm/alarm.qnt',
    main: 'alarm',
    seeds: [...seeds(16), 23, 34, 37, 359, 723],
  },
  {
    name: 'mcp-call',
    spec: 'tools/formal/mcp-call/call.qnt',
    main: 'mcp_call',
    seeds: [...seeds(16), 81, 84, 105, 162, 175],
  },
]

function unwrap<T>(result: CLIProcedure<T>): T {
  if (result.isLeft()) {
    const { msg, stage } = result.value
    throw new Error([msg, ...stage.errors.map((error) => error.explanation)].join('\n'))
  }
  return result.value
}

async function generate(model: (typeof models)[number]): Promise<ItfTrace[]> {
  const args = {
    input: join(root, model.spec),
    main: model.main,
    backend: 'typescript',
    init: 'init',
    step: 'step',
    maxSteps: 12,
    maxSamples: 1,
    nTraces: 1,
    mbt: true,
    verbosity: 0,
    witnesses: [],
    noInvariant: model.noInvariant,
  }
  const loaded = unwrap(await load(args))
  const parsed = unwrap(await parse(loaded))
  const checked = unwrap(await typecheck(parsed))
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kodama-itf-'))
  const generated: ItfTrace[] = []
  for (const seed of model.seeds) {
    const outItf = join(directory.path, `${seed}_{seq}.itf.json`)
    try {
      unwrap(await runSimulator({ ...checked, args: { ...args, seed: BigInt(seed), outItf } }))
      const document: unknown = JSON.parse(
        readFileSync(join(directory.path, `${seed}_0.itf.json`), 'utf8'),
      )
      generated.push({ seed, steps: readItf(document) })
    } catch (cause) {
      throw new Error(`Quint trace ${model.name} seed ${seed}`, { cause })
    }
  }
  return generated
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
