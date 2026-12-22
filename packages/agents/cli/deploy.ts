import { execFileSync } from 'node:child_process'
import * as v from 'valibot'
import parseArgs from 'yargs-parser'
import { MANAGEMENT_DATABASE, MEMORY_DATABASE, SETTINGS_MIGRATION_WORKFLOW } from './deployment.ts'

const DATABASES = [
  { name: MANAGEMENT_DATABASE, migrations: 'sql/management/migrations' },
  { name: MEMORY_DATABASE, migrations: 'sql/memory/migrations' },
]

const Database = v.object({ name: v.string(), uuid: v.string() })

function cf(args: string[]) {
  const shown = args[0] === 'deploy' || args[2] === 'apply'
  return execFileSync('cf', args, {
    stdio: ['inherit', shown ? 'inherit' : 'pipe', 'inherit'],
    encoding: 'utf8',
  })
}

function migrateDatabases(target: string[], run: typeof cf) {
  for (const { name, migrations } of DATABASES) {
    const listed = v.parse(
      v.array(Database),
      JSON.parse(run(['d1', 'list', '--name', name, ...target])),
    )
    const { uuid } =
      listed.find((row) => row.name === name) ??
      v.parse(Database, JSON.parse(run(['d1', 'create', '--name', name, ...target])))
    const selected = [uuid, '--dir', migrations, ...target]
    run(['d1', 'migrations', 'apply', ...selected])
    // cf exits successfully when the operator declines the confirmation.
    const pending = v.parse(
      v.array(v.unknown()),
      JSON.parse(run(['d1', 'migrations', 'list', ...selected])),
    )
    if (pending.length > 0) throw new Error(`Not deployed: ${name} still has pending migrations`)
  }
}

export async function deploy(args: string[], run = cf) {
  // cf intercepts exact version tokens before parsing boolean option values.
  const end = args.indexOf('--')
  const options = end === -1 ? args : args.slice(0, end)
  const values: Record<string, unknown> = parseArgs(options, {
    boolean: ['dry-run', 'local', 'help', 'version', 'quiet', 'force'],
    string: ['mode', 'profile', 'zone'],
    alias: {
      'dry-run': 'dryRun',
      help: 'h',
      version: 'v',
      mode: 'm',
      quiet: 'q',
      force: 'f',
      zone: 'z',
    },
  })
  const printsVersion = options.includes('--version') || options.includes('-v') || values.version
  if (printsVersion || values.help || values.dryRun || values.local) {
    run(['deploy', ...args])
    return
  }

  const target: string[] = []
  if (typeof values.profile === 'string') target.push('--profile', values.profile)
  if (typeof values.mode === 'string') target.push('--mode', values.mode)

  migrateDatabases(target, run)
  run(['deploy', ...args])

  const id = crypto.randomUUID()
  const workflow = SETTINGS_MIGRATION_WORKFLOW
  console.log(`Starting settings migration ${id}`)
  run(['workflows', 'instances', 'create', workflow, '--instance-id', id, ...target])
  const deadline = Date.now() + 10 * 60_000
  while (Date.now() < deadline) {
    const result = run([
      'workflows',
      'instances',
      'get',
      id,
      '--workflow-name',
      workflow,
      '--simple',
      'true',
      ...target,
    ])
    const { status } = v.parse(v.object({ status: v.string() }), JSON.parse(result))
    if (status === 'complete') {
      console.log('Settings migration complete')
      return
    }
    if (
      !['queued', 'running', 'waiting', 'paused', 'waitingForPause', 'rollingBack'].includes(status)
    )
      throw new Error(`Worker deployed, but settings migration ${id} is ${status}`)
    await new Promise((resolve) => setTimeout(resolve, 2_000))
  }
  throw new Error(`Worker deployed, but timed out waiting for settings migration ${id}`)
}

if (import.meta.main) await deploy(process.argv.slice(2))
