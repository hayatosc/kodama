import { expect, it, vi } from 'vite-plus/test'
import { MANAGEMENT_DATABASE, MEMORY_DATABASE, SETTINGS_MIGRATION_WORKFLOW } from './deployment.ts'
import { deploy } from './deploy.ts'

const both = [MANAGEMENT_DATABASE, MEMORY_DATABASE]

function fakeCf({ databases = both, statuses = ['complete'] } = {}) {
  const remaining = [...statuses]
  return vi.fn((args: string[]): string => {
    if (args[0] === 'd1' && args[1] === 'list')
      return JSON.stringify(databases.map((name) => ({ name, uuid: `${name}-id` })))
    if (args[0] === 'workflows' && args[2] === 'get')
      return JSON.stringify({ status: remaining.shift() })
    return ''
  })
}

function commands(run: ReturnType<typeof fakeCf>): string[] {
  return run.mock.calls.map(([args]) => args.join(' '))
}

it('applies database migrations before publishing the Worker', async () => {
  const run = fakeCf()
  await deploy(['--prebuilt', '--profile', 'staging'], run)
  expect(commands(run).slice(0, 5)).toEqual([
    'd1 list --name kodama-management --profile staging',
    'd1 migrations apply kodama-management-id --dir sql/management/migrations --profile staging',
    'd1 list --name kodama-memory --profile staging',
    'd1 migrations apply kodama-memory-id --dir sql/memory/migrations --profile staging',
    'deploy --prebuilt --profile staging',
  ])
})

it('does not publish the Worker when a database migration fails', async () => {
  const run = fakeCf()
  const respond = run.getMockImplementation()
  run.mockImplementation((args) => {
    if (args[1] === 'migrations') throw new Error('migration failed')
    return respond?.(args) ?? ''
  })
  await expect(deploy([], run)).rejects.toThrow('migration failed')
  expect(commands(run)).not.toContain('deploy')
})

it('migrates databases that the first deployment creates', async () => {
  const databases: string[] = []
  const run = fakeCf({ databases })
  const respond = run.getMockImplementation()
  run.mockImplementation((args) => {
    if (args[0] === 'deploy') databases.push(...both)
    return respond?.(args) ?? ''
  })
  await deploy([], run)
  expect(
    commands(run)
      .filter((command) => !command.startsWith('d1 list'))
      .slice(0, 3),
  ).toEqual([
    'deploy',
    'd1 migrations apply kodama-management-id --dir sql/management/migrations',
    'd1 migrations apply kodama-memory-id --dir sql/memory/migrations',
  ])
})

it('reports a database that is still absent after deployment', async () => {
  const run = fakeCf({ databases: [MANAGEMENT_DATABASE] })
  await expect(deploy([], run)).rejects.toThrow(
    'Worker deployed, but database kodama-memory was not found',
  )
})

it('runs the migration on the deployment target and waits for completion', async () => {
  const args = ['--secrets-file', 'agents.env', '--profile=staging', '-m', 'production']
  const run = fakeCf({
    statuses: ['running', 'waitingForPause', 'paused', 'rollingBack', 'complete'],
  })
  vi.useFakeTimers()
  try {
    const result = deploy(args, run)
    await vi.advanceTimersByTimeAsync(8_000)
    await result
  } finally {
    vi.useRealTimers()
  }
  const target = ['--profile', 'staging', '--mode', 'production']
  const calls = run.mock.calls.map(([call]) => call).filter(([group]) => group !== 'd1')
  const id = calls[1]?.[5]
  expect(id).toEqual(expect.any(String))
  expect(calls[0]).toEqual(['deploy', ...args])
  expect(calls[1]).toEqual([
    'workflows',
    'instances',
    'create',
    SETTINGS_MIGRATION_WORKFLOW,
    '--instance-id',
    id,
    ...target,
  ])
  expect(calls).toHaveLength(7)
  expect(calls[6]).toEqual([
    'workflows',
    'instances',
    'get',
    id,
    '--workflow-name',
    SETTINGS_MIGRATION_WORKFLOW,
    '--simple',
    'true',
    ...target,
  ])
})

it.each(['--dry-run', '--dryRun', '--help', '-v', '--local'])(
  'does not start a remote migration for %s',
  async (flag) => {
    const run = vi.fn(() => '')
    await deploy([flag], run)
    expect(run).toHaveBeenCalledExactlyOnceWith(['deploy', flag])
  },
)

it.each([['--version', 'false'], ['-vm', 'staging'], ['-v=true'], ['-qv']])(
  'does not migrate when cf prints its version for %s',
  async (...args) => {
    const run = vi.fn(() => '1.2.0')
    await deploy(args, run)
    expect(run).toHaveBeenCalledExactlyOnceWith(['deploy', ...args])
  },
)

it.each([
  '--dry-run=false',
  '--dryRun=false',
  '--local=false',
  '--version=false',
  '-v=false',
  '-qv=false',
])('migrates after a real deployment with %s', async (flag) => {
  const run = fakeCf()
  await deploy([flag], run)
  expect(commands(run).map((command) => command.split(' ', 1)[0])).toEqual(
    'd1 d1 d1 d1 deploy workflows workflows'.split(' '),
  )
})

it('does not start the settings migration after a failed deployment', async () => {
  const run = fakeCf()
  const respond = run.getMockImplementation()
  run.mockImplementation((args) => {
    if (args[0] === 'deploy') throw new Error('deploy failed')
    return respond?.(args) ?? ''
  })
  await expect(deploy([], run)).rejects.toThrow('deploy failed')
  expect(commands(run).at(-1)).toBe('deploy')
})

it('fails the command when the settings migration fails', async () => {
  await expect(deploy([], fakeCf({ statuses: ['errored'] }))).rejects.toThrow(
    /Worker deployed, but settings migration .* is errored/u,
  )
})
