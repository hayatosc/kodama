import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { createWorkspaceRoomState } from '#entities/workspace/index.js'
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
})

describe('WorkspaceTurnActions', () => {
  it('guards retries by turn and permits another attempt after a failure', async () => {
    const actions = turnActions()
    remote.retryWorkspaceTurn.mockRejectedValue(new Error('failed'))

    const first = actions.retry('a')
    expect(actions.retrying.has('a')).toBe(true)
    await Promise.all([first, actions.retry('a'), actions.retry('b')])
    expect(remote.retryWorkspaceTurn).toHaveBeenCalledTimes(2)
    expect(actions.retrying.size).toBe(0)

    await actions.retry('a')
    expect(remote.retryWorkspaceTurn).toHaveBeenCalledTimes(3)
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
    remote.stopWorkspace.mockRejectedValueOnce(new Error('failed'))

    const first = actions.stopAll()
    expect(actions.stoppingAll).toBe(true)
    await Promise.all([first, actions.stopAll(), actions.stopTurn('a')])
    expect(remote.stopWorkspace.mock.calls).toEqual([[{ workspaceId: 'room' }]])
    expect(actions.stoppingAll).toBe(false)
  })
})
