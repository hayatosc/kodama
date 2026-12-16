/**
 * Starts the browser-e2e stack in registration order: (fake provider unless a real API key is
 * configured) → agents dev server with an isolated Miniflare dev registry and persist directory
 * → UI dev server. The UI only starts once the agents Worker has registered in the isolated
 * registry and answers HTTP, so its first binding resolution sees the real worker. All state
 * lives under the configured state root (wiped per run); the developer's own global registry
 * and `packages/agents/.wrangler/state` are never touched. Long-lived children log to files
 * under the state root so they cannot hold Playwright's pipes open at teardown; if any server
 * child dies mid-run, the stack logs its tail and shuts everything down.
 *
 * @module
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const uiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const agentsDir = path.resolve(uiDir, '..', 'agents')
const stateRoot =
  process.env.KODAMA_E2E_STATE_ROOT ?? path.join(uiDir, 'test-results', '.stack-state')
const registryPath = path.join(stateRoot, 'registry')
const persistPath = path.join(stateRoot, 'agents-state')
const persistV3 = path.join(persistPath, 'v3')
const FAKE_PORT = process.env.KODAMA_E2E_FAKE_PORT ?? '4010'
const AGENTS_PORT = Number(process.env.KODAMA_E2E_AGENTS_PORT ?? 5187)
const UI_PORT = Number(process.env.KODAMA_E2E_UI_PORT ?? 5174)
// Local-only vault key for the dev servers, matching the test binds in
// packages/agents/vitest.worker.config.ts; it encrypts nothing outside the e2e state dir.
const LOCAL_TEST_KEK = 'MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE='

const realKey = !!process.env.KODAMA_E2E_OPENAI_KEY
// Agents-down variant (connection-error suite): start fake + UI against an EMPTY registry
// (no agents Worker), then spawn agents when the test writes the trigger file under the
// state root. Lets the UI's connection-error screen and manual-retry recovery be tested.
const agentsDown = process.env.KODAMA_E2E_AGENTS_DOWN === '1'
const agentsTriggerPath = path.join(stateRoot, 'agents-enabled')
// Clock-restart variant (approval-expiry suite): agents starts normally, then a test
// writes a millisecond offset to the trigger file and only the agents subtree is
// killed and respawned with KODAMA_E2E_CLOCK_OFFSET_MS set (state persists on disk).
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

/** Resolves the stack exit watcher when a non-superseded server child dies. */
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

/**
 * Spawn a long-lived server with its output redirected to a log file instead of inheriting
 * Playwright's pipes: a lingering grandchild would otherwise hold the webServer stdout open
 * and block Playwright's teardown forever.
 */
function spawnServer(
  name: string,
  command: string,
  args: string[],
  options: Parameters<typeof spawn>[2],
) {
  const logPath = path.join(stateRoot, 'logs', `${name}.log`)
  mkdirSync(path.dirname(logPath), { recursive: true })
  const fd = openSync(logPath, 'a')
  // Own process group so shutdown and clock restarts can signal pnpm's vite/workerd descendants.
  const child = spawnChild(command, args, {
    ...options,
    detached: process.platform !== 'win32',
    stdio: ['ignore', fd, fd],
  })
  longLived.push({ name, child, logPath })
  watchExit(name, child, logPath)
  return child
}

/** Signal one spawned process group, falling back to the pid itself when already gone. */
function killPid(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal)
  } catch {
    try {
      process.kill(pid, signal)
    } catch {
      // already gone
    }
  }
}

function killChildren(signal: NodeJS.Signals): void {
  // Signal by process group from the full spawn history, not only live direct children: pnpm
  // wrappers exit on SIGTERM while their vite/workerd grandchildren linger in the same group.
  for (const pid of spawnedPids) killPid(pid, signal)
}

function shutdownLog(line: string): void {
  try {
    appendFileSync(path.join(stateRoot, 'logs', 'shutdown.log'), `${line}\n`)
  } catch {
    // logging is best-effort during teardown
  }
}

// Vite dev servers can linger on SIGTERM (open handles keep their event loops alive), which
// would hold Playwright's webServer pipes open; escalate to SIGKILL after a grace period and
// only exit once the children are actually gone or the grace expires.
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

async function main(): Promise<void> {
  rmSync(stateRoot, { recursive: true, force: true })
  mkdirSync(registryPath, { recursive: true })
  mkdirSync(persistV3, { recursive: true })

  // Both dev servers read the registry through different env vars (Miniflare for the agents
  // Vite plugin, Wrangler for the UI's platform proxy); point both at the isolated directory.
  const baseEnv = {
    ...process.env,
    MINIFLARE_REGISTRY_PATH: registryPath,
    WRANGLER_REGISTRY_PATH: registryPath,
  }

  if (!realKey) {
    spawnServer(
      'fake-provider',
      'node',
      ['--experimental-strip-types', path.join(uiDir, 'e2e', 'fake-provider.ts')],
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
    // On a clock restart the persisted state is already migrated; re-running migrate
    // races the dying worker's DB handles, so only the first spawn prepares/migrates.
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

    // The agents Worker must be registered in the isolated dev registry and answering before
    // the UI dev server starts and resolves its AGENT_SERVICE binding.
    await waitFor(async () => {
      const entry = path.join(registryPath, 'kodama-agents')
      if (!existsSync(entry)) return false
      try {
        const parsed: unknown = JSON.parse(readFileSync(entry, 'utf8'))
        return (
          typeof parsed === 'object' &&
          parsed !== null &&
          'instanceId' in parsed &&
          typeof parsed.instanceId === 'string' &&
          (await httpResponds(AGENTS_PORT))
        )
      } catch {
        return false
      }
    }, 'agents worker registration')
  }

  if (!agentsDown) await spawnAgents()

  spawnServer(
    'ui',
    'pnpm',
    ['exec', 'vp', 'dev', '--port', String(UI_PORT), '--host', '127.0.0.1'],
    { cwd: uiDir, env: baseEnv },
  )
  await waitFor(async () => {
    try {
      return (await fetch(`http://127.0.0.1:${UI_PORT}/`, { signal: AbortSignal.timeout(5_000) }))
        .ok
    } catch {
      return false
    }
  }, 'UI dev server')
  console.log('E2E_STACK_READY')

  if (agentsDown) {
    // Hold the stack up (fake + UI only) until the test writes the trigger file, then
    // bring the agents Worker up so its manual-retry recovery path can be exercised.
    await waitFor(async () => existsSync(agentsTriggerPath), 'agents-enabled trigger file', 900_000)
    await spawnAgents()
  }

  if (clockRestart) {
    // Watch for clock-offset triggers: each one replaces ONLY the agents subtree with
    // a respawn carrying the new KODAMA_E2E_CLOCK_OFFSET_MS (persisted DO/D1 state on
    // disk survives, so sessions and pending approvals carry over the restart).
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
          // Only the slice spawned by spawnAgents itself — later spawns (UI) excluded.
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

  // Any server dying mid-run fails the stack loudly instead of surfacing as test timeouts.
  // (Settled via watchExit; superseded clock-restart generations are ignored.)
  const exited = await exitPromise
  console.error(
    `[serve-stack] ${exited.name} exited (${exited.code}); last log lines:\n${tailLog(exited.logPath)}`,
  )
  await shutdown(1)
}

main().catch((error: unknown) => {
  console.error(error)
  void shutdown(1)
})
