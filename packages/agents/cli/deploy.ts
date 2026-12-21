import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import * as v from 'valibot'
import { SETTINGS_MIGRATION_WORKFLOW } from '../src/contracts.ts'

function cf(args: string[]) {
  return execFileSync('cf', args, {
    stdio: ['inherit', args[0] === 'deploy' ? 'inherit' : 'pipe', 'inherit'],
    encoding: 'utf8',
  })
}

export async function deploy(args: string[], run = cf) {
  const { values } = parseArgs({
    args,
    strict: false,
    options: {
      profile: { type: 'string' },
      mode: { type: 'string', short: 'm' },
      'dry-run': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  })
  run(['deploy', ...args])
  if ('dry-run' in values || 'dryRun' in values || values.help || values.version || values.local)
    return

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
    if (!['queued', 'running', 'waiting'].includes(status))
      throw new Error(`Worker deployed, but settings migration ${id} is ${status}`)
    await delay(2_000)
  }
  throw new Error(`Worker deployed, but timed out waiting for settings migration ${id}`)
}

if (import.meta.main) await deploy(process.argv.slice(2))
