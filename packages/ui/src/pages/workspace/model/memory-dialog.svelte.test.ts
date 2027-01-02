import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { toast } from '#shared/ui/toast/index.js'
import { WorkspaceMemoryDialogModel } from './memory-dialog.svelte.js'
import type { WorkspaceMemoryView } from '@kodama/agents/protocol'

const remote = vi.hoisted(() => ({
  loadWorkspaceMemories: vi.fn(),
  mutateWorkspaceMemory: vi.fn(),
  openWorkspaceMemorySource: vi.fn(),
}))

vi.mock('#widgets/app-shell/index.js', () => remote)
vi.mock('#shared/ui/toast/index.js', () => ({ toast: vi.fn() }))

const memory: WorkspaceMemoryView = {
  memoryId: 'memory-1',
  scope: 'workspace:room',
  scopeKind: 'workspace',
  kind: 'fact',
  content: 'remembered fact',
  origin: 'extraction',
  importance: 0.5,
  pinned: false,
  required: false,
  overrides: false,
  observedAt: 1,
  createdAt: 1,
  revision: 1,
  source: { kind: 'workspace', id: 'room', available: true },
}

function query(current?: {
  memories: WorkspaceMemoryView[]
  nextBefore?: string
  sharedScopes?: string[]
}) {
  return {
    current,
    refresh: vi.fn(async () => undefined),
  }
}

beforeEach(() => {
  vi.mocked(toast).mockClear()
  remote.loadWorkspaceMemories.mockReset()
  remote.mutateWorkspaceMemory.mockReset()
  remote.openWorkspaceMemorySource.mockReset()
})

describe('WorkspaceMemoryDialogModel', () => {
  it('discards a stale load-more page after the list refreshes', async () => {
    const state = query({ memories: [memory], nextBefore: 'before-1' })
    const model = new WorkspaceMemoryDialogModel(
      () => 'room',
      () => state,
    )
    const page = Promise.withResolvers<{
      memories: WorkspaceMemoryView[]
      nextBefore?: string
    }>()
    remote.loadWorkspaceMemories.mockReturnValueOnce(page.promise)

    const loading = model.loadMore()
    state.current = { memories: [memory] }
    await model.refreshList()
    page.resolve({ memories: [{ ...memory, memoryId: 'memory-2' }] })
    await loading

    expect(model.more).toEqual([])
    expect(model.loadingMore).toBe(false)
  })

  it('clears source loading when the source is unavailable', async () => {
    const model = new WorkspaceMemoryDialogModel(
      () => 'room',
      () => query(),
    )
    remote.openWorkspaceMemorySource.mockResolvedValueOnce({ available: false })

    await model.openSource(memory)

    expect(model.sourceLoading).toBe(false)
    expect(model.sourceOpen).toBeUndefined()
    expect(model.unavailableSources.has(memory.memoryId)).toBe(true)
  })

  it('does not report a successful edit as failed when the following refresh fails', async () => {
    const state = query({ memories: [memory] })
    state.refresh.mockRejectedValueOnce(new Error('refresh failed'))
    const model = new WorkspaceMemoryDialogModel(
      () => 'room',
      () => state,
    )
    remote.mutateWorkspaceMemory.mockResolvedValueOnce({ status: 'applied' })
    model.startEdit(memory)

    await model.saveEdit(memory)

    expect(toast).toHaveBeenCalledTimes(1)
    expect(toast).toHaveBeenCalledWith('メモリを更新しました')
    expect(model.error).toBeTruthy()

    await model.refreshList()
    expect(model.error).toBeUndefined()
  })
})
