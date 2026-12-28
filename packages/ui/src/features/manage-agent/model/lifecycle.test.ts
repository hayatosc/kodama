import { beforeEach, expect, test, vi } from 'vite-plus/test'
import { toast } from '#shared/ui/toast/index.js'
import { agentRows } from '#testing/settings.js'
import { reportCreate, reportMove, reportRename, reportUndo } from './lifecycle.js'
import type { AgentSummary } from '@kodama/agents/protocol'

const reads = vi.hoisted<{
  registry: { current: AgentSummary[]; error: boolean }
  detail: { current: { agent?: AgentSummary }; error: boolean }
}>(() => ({
  registry: { current: [], error: false },
  detail: { current: {}, error: false },
}))
const rename = vi.hoisted(() => vi.fn())
const create = vi.hoisted(() => vi.fn())
const rollback = vi.hoisted(() => vi.fn())
vi.mock('#features/manage-agent/api/agent-management.remote.js', () => ({
  createAgent: create,
  moveAgent: () => Promise.reject(new Error('lifecycle_error')),
  renameAgent: rename,
  rollbackConfig: rollback,
  adminAgents: () => reads.registry,
  agentConfig: () => reads.detail,
}))
vi.mock('#shared/ui/toast/index.js', () => ({ toast: vi.fn() }))

beforeEach(() => {
  vi.mocked(toast).mockClear()
  rename.mockReset()
  create.mockReset()
  rollback.mockReset()
})

test.each([
  ['committed', /削除予定/],
  ['committed-detail-only', /削除予定/],
  ['refused', /削除できませんでした/],
  ['unknown', /削除できたか分かりません/],
] as const)('delete failure: %s', async (outcome, title) => {
  const [agent] = agentRows
  if (!agent) throw new Error('Missing agent')
  reads.registry.current = [agent]
  reads.registry.error = reads.detail.error = false
  reads.detail.current.agent = agent
  const reread = Promise.withResolvers<void>()
  const refresh = vi.fn(async () => {
    await reread.promise
    if (outcome === 'committed') reads.registry.current = [{ ...agent, status: 'deleting' }]
    if (outcome === 'committed-detail-only') {
      reads.registry.error = true
      reads.detail.current.agent = { ...agent, status: 'deleting' }
    }
    if (outcome === 'unknown') reads.registry.error = reads.detail.error = true
  })
  const done = reportMove(agent, 'delete', refresh)
  await Promise.resolve()
  expect(refresh).toHaveBeenCalledWith(agent.agentId)
  expect(toast).not.toHaveBeenCalled()
  reread.resolve()
  await done
  expect(toast).toHaveBeenCalledWith(expect.stringMatching(title), {
    description: '時間をおいてもう一度お試しください。',
    variant: 'destructive',
  })
})

test('undo restores the previous settings or the previous name', async () => {
  const refresh = vi.fn(async () => {})
  const change = { agentId: 'agent', version: 3 }
  await reportUndo({ ...change, undo: { version: 2 } }, refresh)
  expect(rollback).toHaveBeenCalledWith(
    expect.objectContaining({ agentId: 'agent', toVersion: 2, expectedVersion: 3 }),
  )
  expect(rename).not.toHaveBeenCalled()
  await reportUndo({ ...change, undo: { displayName: '企画' } }, refresh)
  expect(rename).toHaveBeenCalledWith({ agentId: 'agent', displayName: '企画' })
  expect(refresh).toHaveBeenCalledTimes(2)
  expect(toast).toHaveBeenLastCalledWith('変更を元に戻しました', { variant: 'success' })
})

test('undo says when it could not be done', async () => {
  rollback.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await reportUndo({ agentId: 'agent', version: 3, undo: { version: 2 } }, async () => {})
  expect(toast).toHaveBeenCalledExactlyOnceWith(
    '変更を元に戻せたか分かりません',
    expect.objectContaining({ variant: 'destructive' }),
  )
})

test('rename reports success and returns true', async () => {
  const [agent] = agentRows
  if (!agent) throw new Error('Missing agent')
  rename.mockResolvedValueOnce({ ...agent, displayName: 'Renamed' })
  const refresh = vi.fn(async () => {})
  await expect(reportRename(agent.agentId, { displayName: 'Renamed' }, refresh)).resolves.toBe(true)
  expect(rename).toHaveBeenCalledWith({ agentId: agent.agentId, displayName: 'Renamed' })
  expect(refresh).toHaveBeenCalledWith(agent.agentId)
  expect(toast).toHaveBeenCalledWith('名前を変更しました', {
    variant: 'success',
  })
})

test('create reports success and returns the new agent', async () => {
  const [agent] = agentRows
  if (!agent) throw new Error('Missing agent')
  const created = { ...agent, displayName: 'Notes' }
  create.mockResolvedValueOnce(created)
  await expect(reportCreate({ requestId: 'create-1', displayName: 'Notes' })).resolves.toEqual(
    created,
  )
  expect(create).toHaveBeenCalledWith({
    requestId: 'create-1',
    displayName: 'Notes',
  })
  expect(toast).toHaveBeenCalledWith('エージェントを作成しました', {
    variant: 'success',
  })
})

test.each([
  [
    { status: 400, body: { message: 'invalid_request' } },
    'エージェントを作成できませんでした',
    '入力内容を確認してやり直してください。',
  ],
  [
    new Error('network down'),
    'エージェントを作成できたか分かりません',
    '時間をおいてもう一度お試しください。',
  ],
] as const)('create failure reports the reason', async (failure, title, description) => {
  create.mockRejectedValueOnce(failure)
  await expect(
    reportCreate({ requestId: 'create-1', displayName: 'Notes' }),
  ).resolves.toBeUndefined()
  expect(toast).toHaveBeenCalledWith(title, {
    description,
    variant: 'destructive',
  })
})

test.each([
  [
    { status: 400, body: { message: 'invalid_request' } },
    /変更できませんでした/,
    '入力内容を確認してやり直してください。',
  ],
  [
    { status: 409, body: { message: 'conflict' } },
    /変更できませんでした/,
    '別の更新と競合しました。確認してやり直してください。',
  ],
  [
    { status: 404, body: { message: 'Unknown agent: 019abf00-0000-7000-8000-000000000001' } },
    /変更できませんでした/,
    'エージェントが見つかりません。',
  ],
  [new Error('network down'), /変更できたか分かりません/, '時間をおいてもう一度お試しください。'],
] as const)('rename failure reports the outcome', async (failure, title, description) => {
  const [agent] = agentRows
  if (!agent) throw new Error('Missing agent')
  rename.mockRejectedValueOnce(failure)
  const refresh = vi.fn(async () => {})
  await expect(reportRename(agent.agentId, { displayName: 'Renamed' }, refresh)).resolves.toBe(
    false,
  )
  expect(refresh).toHaveBeenCalledWith(agent.agentId)
  expect(toast).toHaveBeenCalledWith(expect.stringMatching(title), {
    description,
    variant: 'destructive',
  })
})

test('pause acknowledgement lost: a later resume in the detail read supersedes the list', async () => {
  const [agent] = agentRows
  if (!agent) throw new Error('Missing agent')
  await reportMove(agent, 'pause', async () => {
    reads.registry.error = reads.detail.error = false
    reads.registry.current = [{ ...agent, status: 'pausing', updatedAt: 10 }]
    reads.detail.current.agent = { ...agent, status: 'active', updatedAt: 11 }
  })
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('現在の状態：稼働中'), {
    description: '時間をおいてもう一度お試しください。',
    variant: 'destructive',
  })
})
