import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { createWorkspaceRoomState } from '#entities/workspace/index.js'
import { toast } from '#shared/ui/toast/index.js'
import { WorkspaceTurnActions } from './workspace-turn-actions.svelte.js'

const remote = vi.hoisted(() => ({ retryWorkspaceTurn: vi.fn(), stopWorkspace: vi.fn() }))
vi.mock('#widgets/app-shell/index.js', () => remote)
vi.mock('#shared/ui/toast/index.js', () => ({ toast: vi.fn() }))

function turnActions() {
  const room = createWorkspaceRoomState(async () => ({
    markWorkspaceRead: vi.fn(),
    workspaceHistory: vi.fn(),
  }))
  return new WorkspaceTurnActions({ workspaceId: () => 'room', room: () => room })
}

beforeEach(() => {
  remote.retryWorkspaceTurn.mockReset()
  remote.stopWorkspace.mockReset()
  vi.mocked(toast).mockClear()
})

describe('WorkspaceTurnActions', () => {
  it('guards retries by turn and permits another attempt after a failure', async () => {
    const actions = turnActions()
    remote.retryWorkspaceTurn.mockRejectedValue(new Error('forbidden'))

    const first = actions.retry('a')
    expect(actions.retrying.has('a')).toBe(true)
    await Promise.all([first, actions.retry('a'), actions.retry('b')])
    expect(remote.retryWorkspaceTurn).toHaveBeenCalledTimes(2)
    expect(actions.retrying.size).toBe(0)

    await actions.retry('a')
    expect(remote.retryWorkspaceTurn).toHaveBeenCalledTimes(3)
    expect(toast).toHaveBeenCalledTimes(3)
    expect(toast).toHaveBeenCalledWith(
      '返信を再試行できませんでした',
      expect.objectContaining({
        variant: 'destructive',
        description: 'この操作を行う権限がありません。',
      }),
    )
  })

  it('prevents retries and stop-all from overlapping in either order', async () => {
    const actions = turnActions()
    remote.retryWorkspaceTurn.mockRejectedValueOnce(new Error('timeout'))
    remote.stopWorkspace.mockResolvedValue({ turns: [] })

    await Promise.all([actions.retry('a'), actions.stopAll()])
    expect(remote.stopWorkspace).not.toHaveBeenCalled()

    await Promise.all([actions.stopAll(), actions.retry('b')])
    expect(remote.stopWorkspace).toHaveBeenCalledOnce()
    expect(remote.retryWorkspaceTurn).toHaveBeenCalledOnce()
    expect(actions.turnBusy('b')).toBe(false)
  })

  it('serializes stop and retry for the same turn in either order', async () => {
    const actions = turnActions()
    remote.stopWorkspace.mockResolvedValue({ turns: [] })
    remote.retryWorkspaceTurn.mockRejectedValueOnce(new Error('failed'))
    await Promise.all([actions.stopTurn('a'), actions.retry('a')])
    expect(remote.retryWorkspaceTurn).not.toHaveBeenCalled()
    await Promise.all([actions.retry('a'), actions.stopTurn('a')])
    expect(remote.stopWorkspace).toHaveBeenCalledTimes(1)
    expect(remote.retryWorkspaceTurn).toHaveBeenCalledTimes(1)
    expect(actions.turnBusy('a')).toBe(false)
  })

  it('stops each turn only once while allowing independent stops', async () => {
    const actions = turnActions()
    remote.stopWorkspace.mockResolvedValue({ turns: [] })

    const first = actions.stopTurn('a')
    expect(actions.stopping.has('a')).toBe(true)
    await Promise.all([first, actions.stopTurn('a'), actions.stopTurn('b')])
    expect(remote.stopWorkspace.mock.calls).toEqual([
      [{ workspaceId: 'room', turnId: 'a' }],
      [{ workspaceId: 'room', turnId: 'b' }],
    ])
    expect(actions.stopping.size).toBe(0)
  })

  it('blocks duplicate stops during stop-all and releases the guard on failure', async () => {
    const actions = turnActions()
    remote.stopWorkspace.mockRejectedValueOnce(new Error('timeout'))

    const first = actions.stopAll()
    expect(actions.stoppingAll).toBe(true)
    await Promise.all([first, actions.stopAll(), actions.stopTurn('a')])
    expect(remote.stopWorkspace.mock.calls).toEqual([[{ workspaceId: 'room' }]])
    expect(actions.stoppingAll).toBe(false)
    expect(toast).toHaveBeenCalledTimes(1)
    expect(toast).toHaveBeenCalledWith(
      '返信を停止できませんでした',
      expect.objectContaining({
        variant: 'destructive',
        description: '処理がタイムアウトしました。時間をおいてやり直してください。',
      }),
    )
  })

  it('blocks stop-all while a per-turn stop is in flight', async () => {
    const actions = turnActions()
    remote.stopWorkspace.mockResolvedValue({ turns: [] })

    const first = actions.stopTurn('a')
    await Promise.all([first, actions.stopAll()])
    expect(remote.stopWorkspace.mock.calls).toEqual([[{ workspaceId: 'room', turnId: 'a' }]])
  })
})
