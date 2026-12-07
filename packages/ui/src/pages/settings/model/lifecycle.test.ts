/** Lifecycle failures must report the post-command read, not cached pre-delete state. @module */
import { beforeEach, expect, test, vi } from 'vite-plus/test'
import { toast } from '#shared/ui/toast/index.js'
import { agentRows } from '#testing/settings.js'
import { reportMove } from './lifecycle.js'
import type { AgentSummary } from '@kodama/agents/protocol'

const reads = vi.hoisted<{
  registry: { current: AgentSummary[]; error: boolean }
  detail: { current: { agent?: AgentSummary }; error: boolean }
}>(() => ({
  registry: { current: [], error: false },
  detail: { current: {}, error: false },
}))
vi.mock('../api/settings.remote.js', () => ({
  moveAgent: () => Promise.reject(new Error('lifecycle_error')),
  adminAgents: () => reads.registry,
  agentConfig: () => reads.detail,
}))
vi.mock('#shared/ui/toast/index.js', () => ({ toast: vi.fn() }))

beforeEach(() => {
  vi.mocked(toast).mockClear()
})

test.each([
  ['committed', /削除予定/],
  ['committed-detail-only', /削除予定/],
  ['refused', /削除できませんでした/],
  ['unknown', /削除したか確認できませんでした/],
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
    description: 'lifecycle_error',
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
    description: 'lifecycle_error',
    variant: 'destructive',
  })
})
