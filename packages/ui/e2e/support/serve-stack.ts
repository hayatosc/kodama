import { spawn, type ChildProcess } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const uiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const agentsDir = path.resolve(uiDir, '..', 'agents')
const stateRoot =
  process.env.KODAMA_E2E_STATE_ROOT ?? path.join(uiDir, 'test-results', '.stack-state')
const registryPath = path.join(stateRoot, 'registry')
const persistPath = path.join(stateRoot, 'agents-state')
const persistV3 = path.join(persistPath, 'v3')
const FAKE_PORT = process.env.KODAMA_E2E_FAKE_PORT ?? '4010'
const AGENTS_PORT = Number(process.env.KODAMA_E2E_AGENTS_PORT ?? 5187)
const UI_PORT = Number(process.env.KODAMA_E2E_UI_PORT ?? 5174)
const LOCAL_TEST_KEK = 'MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE='

const realKey = !!process.env.KODAMA_E2E_OPENAI_KEY
const agentsDown = process.env.KODAMA_E2E_AGENTS_DOWN === '1'
const agentsTriggerPath = path.join(stateRoot, 'agents-enabled')
const clockRestart = process.env.KODAMA_E2E_CLOCK_RESTART === '1'
const clockTriggerPath = path.join(stateRoot, 'clock-offset')
const supersededChildren = new Set<ChildProcess>()
let currentAgentsChild: ChildProcess | undefined
let agentsPidStart = 0
let agentsPidEnd = 0
type ExitInfo = { name: string; code: number | null; logPath: string }
let resolveExit: ((info: ExitInfo) => void) | undefined
const exitPromise = new Promise<ExitInfo>((resolve) => {
  resolveExit = resolve
})

function watchExit(name: string, child: ChildProcess, logPath: string): void {
  child.on('exit', (code) => {
    if (supersededChildren.has(child)) return
    resolveExit?.({ name, code, logPath })
  })
}
const children = new Set<ChildProcess>()
const spawnedPids: number[] = []
const longLived: Array<{ name: string; child: ChildProcess; logPath: string }> = []

function spawnChild(command: string, args: string[], options: Parameters<typeof spawn>[2]) {
  const child = spawn(command, args, { stdio: 'inherit', ...options })
  children.add(child)
  if (child.pid !== undefined) spawnedPids.push(child.pid)
  child.on('exit', () => children.delete(child))
  return child
}

function spawnServer(
  name: string,
  command: string,
  args: string[],
  options: Parameters<typeof spawn>[2],
) {
  const logPath = path.join(stateRoot, 'logs', `${name}.log`)
  mkdirSync(path.dirname(logPath), { recursive: true })
  const fd = openSync(logPath, 'a')
  const child = spawnChild(command, args, {
    ...options,
    detached: process.platform !== 'win32',
    stdio: ['ignore', fd, fd],
  })
  longLived.push({ name, child, logPath })
  watchExit(name, child, logPath)
  return child
}

function killPid(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal)
  } catch {
    try {
      process.kill(pid, signal)
    } catch {}
  }
}

function killChildren(signal: NodeJS.Signals): void {
  for (const pid of spawnedPids) killPid(pid, signal)
}

function shutdownLog(line: string): void {
  try {
    appendFileSync(path.join(stateRoot, 'logs', 'shutdown.log'), `${line}\n`)
  } catch {}
}

let shuttingDown = false
async function shutdown(code: number): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  shutdownLog(`shutdown(${code}) spawned=${spawnedPids.join(',')}`)
  killChildren('SIGTERM')
  await new Promise((resolve) => setTimeout(resolve, 1_000))
  shutdownLog('shutdown: SIGKILL')
  killChildren('SIGKILL')
  await new Promise((resolve) => setTimeout(resolve, 500))
  shutdownLog('shutdown: exit')
  process.exit(code)
}

process.on('SIGINT', () => void shutdown(130))
process.on('SIGTERM', () => void shutdown(143))

function run(command: string, args: string[], options: Parameters<typeof spawn>[2]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawnChild(command, args, options ?? {})
    child.on('error', reject)
    child.on('exit', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`${command} ${args.join(' ')} exited with code ${code}`))
    })
  })
}

async function waitFor(predicate: () => Promise<boolean>, label: string, timeoutMs = 300_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 1_000))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function httpResponds(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2_000) })
    return true
  } catch {
    return false
  }
}

function tailLog(logPath: string, lines = 40): string {
  try {
    return readFileSync(logPath, 'utf8').split('\n').slice(-lines).join('\n')
  } catch {
    return '(no log file)'
  }
}

function describeExit({ name, code, logPath }: ExitInfo): string {
  return `[serve-stack] ${name} exited (${code}); last log lines:\n${tailLog(logPath)}`
}

async function main(): Promise<void> {
  for (const port of [...(realKey ? [] : [Number(FAKE_PORT)]), AGENTS_PORT, UI_PORT]) {
    if (await httpResponds(port)) throw new Error(`Port ${port} is already in use`)
  }
  rmSync(stateRoot, { recursive: true, force: true })
  mkdirSync(registryPath, { recursive: true })
  mkdirSync(persistV3, { recursive: true })

  const baseEnv = {
    ...process.env,
    MINIFLARE_REGISTRY_PATH: registryPath,
    WRANGLER_REGISTRY_PATH: registryPath,
    CLOUDFLARE_DEV_REGISTRY_PATH: registryPath,
  }

  if (!realKey) {
    spawnServer(
      'fake-provider',
      'node',
      ['--experimental-strip-types', path.join(uiDir, 'e2e', 'support', 'fake-provider.ts')],
      {
        cwd: uiDir,
        env: { ...baseEnv, FAKE_PROVIDER_PORT: FAKE_PORT },
      },
    )
    await waitFor(async () => {
      try {
        return (await fetch(`http://127.0.0.1:${FAKE_PORT}/__state`)).ok
      } catch {
        return false
      }
    }, 'fake provider')
  }

  const spawnAgents = async (opts?: {
    restart?: boolean
    clockOffsetMs?: string
  }): Promise<void> => {
    if (!opts?.restart) {
      await run('pnpm', ['db:prepare'], { cwd: agentsDir, env: baseEnv })
      await run('node', ['--experimental-strip-types', 'cli/migrate.ts', persistV3], {
        cwd: agentsDir,
        env: baseEnv,
      })
    }

    const agentsEnv = {
      ...baseEnv,
      KODAMA_E2E_PERSIST_PATH: persistPath,
      KODAMA_E2E_KEK: LOCAL_TEST_KEK,
      ...(realKey ? {} : { KODAMA_E2E_OPENAI_BASE_URL: `http://127.0.0.1:${FAKE_PORT}/v1` }),
      ...(opts?.clockOffsetMs !== undefined
        ? { KODAMA_E2E_CLOCK_OFFSET_MS: opts.clockOffsetMs }
        : {}),
    }
    agentsPidStart = spawnedPids.length
    currentAgentsChild = spawnServer(
      'agents',
      'pnpm',
      ['exec', 'vp', 'dev', '--port', String(AGENTS_PORT), '--host', '127.0.0.1'],
      { cwd: agentsDir, env: agentsEnv },
    )
    agentsPidEnd = spawnedPids.length

    await waitFor(async () => {
      const entry = path.join(registryPath, 'kodama-agents')
      try {
        if (existsSync(entry)) {
          const parsed: unknown = JSON.parse(readFileSync(entry, 'utf8'))
          if (
            typeof parsed === 'object' &&
            parsed !== null &&
            'instanceId' in parsed &&
            typeof parsed.instanceId === 'string' &&
            (await httpResponds(AGENTS_PORT))
          )
            return true
        }
        const response = await fetch(
          `http://127.0.0.1:${AGENTS_PORT}/cdn-cgi/local/explorer/api/local/workers`,
          { signal: AbortSignal.timeout(2_000) },
        )
        if (!response.ok) return false
        const data: unknown = await response.json()
        return (
          typeof data === 'object' &&
          data !== null &&
          'result' in data &&
          Array.isArray(data.result) &&
          data.result.some(
            (worker: unknown) =>
              typeof worker === 'object' &&
              worker !== null &&
              'name' in worker &&
              worker.name === 'kodama-agents',
          )
        )
      } catch {
        return false
      }
    }, 'agents worker registration')
  }

  const agentsReady = agentsDown ? undefined : spawnAgents()

  spawnServer(
    'ui',
    'pnpm',
    ['exec', 'vp', 'dev', '--port', String(UI_PORT), '--host', '127.0.0.1'],
    { cwd: uiDir, env: baseEnv },
  )
  const uiReady = waitFor(async () => {
    try {
      return (await fetch(`http://127.0.0.1:${UI_PORT}/`, { signal: AbortSignal.timeout(5_000) }))
        .ok
    } catch {
      return false
    }
  }, 'UI dev server')
  const early = await Promise.race([
    Promise.all([agentsReady, uiReady]).then(() => undefined),
    exitPromise,
  ])
  if (early) throw new Error(describeExit(early))
  console.log('E2E_STACK_READY')

  if (agentsDown) {
    await waitFor(async () => existsSync(agentsTriggerPath), 'agents-enabled trigger file', 900_000)
    await spawnAgents()
  }

  if (clockRestart) {
    void (async () => {
      try {
        for (;;) {
          while (!existsSync(clockTriggerPath)) {
            await new Promise((resolve) => setTimeout(resolve, 250))
          }
          const raw = readFileSync(clockTriggerPath, 'utf8')
          rmSync(clockTriggerPath, { force: true })
          const value = Number.parseInt(raw.trim(), 10)
          if (!Number.isFinite(value) || value < 0) continue
          if (currentAgentsChild !== undefined) supersededChildren.add(currentAgentsChild)
          const pids = spawnedPids.slice(agentsPidStart, agentsPidEnd)
          for (const pid of pids) killPid(pid, 'SIGTERM')
          await new Promise((resolve) => setTimeout(resolve, 1_000))
          for (const pid of pids) killPid(pid, 'SIGKILL')
          await waitFor(
            async () => !(await httpResponds(AGENTS_PORT)),
            'agents port down for clock restart',
            30_000,
          ).catch(() => undefined)
          await spawnAgents({ restart: true, clockOffsetMs: String(value) })
        }
      } catch (error) {
        console.error('[serve-stack] clock restart watcher failed', error)
        await shutdown(1)
      }
    })()
  }

  const exited = await exitPromise
  console.error(describeExit(exited))
  await shutdown(1)
}

main().catch((error: unknown) => {
  console.error(error)
  void shutdown(1)
})
