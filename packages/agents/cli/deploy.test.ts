import { expect, it, vi } from 'vite-plus/test'
import { SETTINGS_MIGRATION_WORKFLOW } from '../src/contracts.ts'
import { deploy } from './deploy.ts'

it('runs the migration on the deployment target and waits for completion', async () => {
  const args = ['--secrets-file', 'agents.env', '--profile=staging', '-m', 'production']
  const run = vi
    .fn<(args: string[]) => string>()
    .mockReturnValueOnce('')
    .mockReturnValueOnce('{}')
    .mockReturnValueOnce('{"status":"running"}')
    .mockReturnValueOnce('{"status":"complete"}')
  vi.useFakeTimers()
  try {
    const result = deploy(args, run)
    await vi.advanceTimersByTimeAsync(2_000)
    await result
  } finally {
    vi.useRealTimers()
  }
  const target = ['--profile', 'staging', '--mode', 'production']
  const id = run.mock.calls[1]?.[0][5]
  expect(id).toEqual(expect.any(String))
  expect(run).toHaveBeenNthCalledWith(1, ['deploy', ...args])
  expect(run).toHaveBeenNthCalledWith(2, [
    'workflows',
    'instances',
    'create',
    SETTINGS_MIGRATION_WORKFLOW,
    '--instance-id',
    id,
    ...target,
  ])
  expect(run).toHaveBeenNthCalledWith(4, [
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

it('does not start a migration after a failed deployment', async () => {
  const run = vi.fn(() => {
    throw new Error('deploy failed')
  })
  await expect(deploy([], run)).rejects.toThrow('deploy failed')
  expect(run).toHaveBeenCalledTimes(1)
})

it('fails the command when the migration fails', async () => {
  await expect(deploy([], () => '{"status":"errored"}')).rejects.toThrow(
    /Worker deployed, but settings migration .* is errored/u,
  )
})
