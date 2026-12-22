import { execFileSync } from 'node:child_process'
import * as v from 'valibot'
import parseArgs from 'yargs-parser'
import { SETTINGS_MIGRATION_WORKFLOW } from './deployment.ts'

function cf(args: string[]) {
  return execFileSync('cf', args, {
    stdio: ['inherit', args[0] === 'deploy' ? 'inherit' : 'pipe', 'inherit'],
    encoding: 'utf8',
  })
}

export async function deploy(args: string[], run = cf) {
  run(['deploy', ...args])
  // cf intercepts exact version tokens before parsing boolean option values.
  const end = args.indexOf('--')
  const options = end === -1 ? args : args.slice(0, end)
  if (options.includes('--version') || options.includes('-v')) return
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
  if (values.help || values.version || values.dryRun || values.local) return

  const target: string[] = []
  if (typeof values.profile === 'string') target.push('--profile', values.profile)
  if (typeof values.mode === 'string') target.push('--mode', values.mode)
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
