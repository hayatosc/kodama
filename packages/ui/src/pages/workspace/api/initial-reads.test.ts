import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

const remote = vi.hoisted(() => ({
  workspace: vi.fn(),
  unreadCounts: vi.fn(),
  catalog: vi.fn(),
  agentDetails: vi.fn(),
  agentApprovals: vi.fn(),
  agentOperations: vi.fn(),
  openingTranscript: vi.fn(),
  memoryReports: vi.fn(),
  missingSeedProviders: vi.fn(),
}))
vi.mock('./workspace.remote.js', () => remote)

const { readInitial, warmAgent } = await import('./initial-reads.js')

const MAIN = { agentId: 'main', kind: 'working', status: 'active', slug: 'assistant' }
const MEMORY = { agentId: 'memory', kind: 'dedicated', status: 'active' }

function later<T>(value: T, ms: number): Promise<T> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms, value)
  })
}

async function timed<T>(work: Promise<T>): Promise<{ result: T; ms: number }> {
  const start = Date.now()
  const done = work.then((result) => ({ result, ms: Date.now() - start }))
  await vi.advanceTimersByTimeAsync(10_000)
  return done
}

beforeEach(() => {
  vi.useFakeTimers()
  for (const [name, read] of Object.entries(remote)) {
    read.mockReset()
    read.mockImplementation(() => later(name, 100))
  }
  remote.workspace.mockImplementation(() => later({ agents: [MAIN, MEMORY] }, 100))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('readInitial', () => {
  test('reads a linked agent alongside the registry', async () => {
    remote.unreadCounts.mockImplementation(() => later('unreadCounts', 50))
    const { result, ms } = await timed(readInitial('main'))
    expect(ms).toBe(100)
    expect(result).toMatchObject({
      agentId: 'main',
      registry: { value: { agents: [MAIN, MEMORY] } },
      details: { value: 'agentDetails' },
      approvals: { value: 'agentApprovals' },
      operations: { value: 'agentOperations' },
      transcript: { value: 'openingTranscript' },
      catalog: { value: 'catalog' },
      unread: { value: 'unreadCounts' },
    })
  })

  test('opens the main agent when none is linked', async () => {
    const { result, ms } = await timed(readInitial(undefined))
    expect(ms).toBe(200)
    expect(result).toMatchObject({ agentId: 'main', transcript: { value: 'openingTranscript' } })
  })

  test('streams the main agent once a slow registry names it', async () => {
    remote.workspace.mockImplementation(() => later({ agents: [MAIN] }, 1_000))
    const { result, ms } = await timed(readInitial(undefined))
    expect(ms).toBe(500)
    expect(result.agentId).toBeUndefined()
    if (!result.transcript || !('arriving' in result.transcript)) throw new Error('not streamed')
    await expect(result.transcript.arriving).resolves.toBe('openingTranscript')
    expect(remote.openingTranscript).toHaveBeenCalledWith('main')
  })

  test('never waits for unread counts, and streams them instead', async () => {
    remote.unreadCounts.mockImplementation(() => later({ main: 2 }, 1_000))
    const { result, ms } = await timed(readInitial('main'))
    expect(ms).toBe(100)
    expect(result.unread).toEqual({ arriving: expect.any(Promise) })
    if (!result.unread || !('arriving' in result.unread)) throw new Error('not streamed')
    await expect(result.unread.arriving).resolves.toEqual({ main: 2 })
  })

  test('streams a slow conversation once the render budget is spent', async () => {
    remote.openingTranscript.mockImplementation(() => later('slow', 1_000))
    const { result, ms } = await timed(readInitial('main'))
    expect(ms).toBe(500)
    expect(result.details).toEqual({ value: 'agentDetails' })
    if (!result.transcript || !('arriving' in result.transcript)) throw new Error('not streamed')
    await expect(result.transcript.arriving).resolves.toBe('slow')
  })

  test('closes the stream on a read that hangs, and leaves a failed one to the browser', async () => {
    remote.agentOperations.mockImplementation(() => new Promise(() => {}))
    remote.agentApprovals.mockImplementation(() => Promise.reject(new Error('down')))
    const { result } = await timed(readInitial('main'))
    expect(result.approvals).toBeUndefined()
    if (!result.operations || !('arriving' in result.operations)) throw new Error('not streamed')
    await expect(result.operations.arriving).resolves.toBeUndefined()
  })

  test('reads reports for the memory agent and missing providers for an empty registry', async () => {
    expect((await timed(readInitial('memory'))).result.reports).toEqual({ value: 'memoryReports' })
    remote.workspace.mockImplementation(() => later({ agents: [] }, 100))
    const { result } = await timed(readInitial(undefined))
    expect(result).toMatchObject({ missingProviders: { value: 'missingSeedProviders' } })
    expect(result.agentId).toBeUndefined()
  })
})

describe('warmAgent', () => {
  test('warms another agent, not the one already on screen', () => {
    const other = { ...MAIN, agentId: 'other', slug: 'other' }
    remote.workspace.mockReturnValue({ current: { agents: [MAIN, other] } })
    warmAgent('main', undefined)
    warmAgent('other', 'other')
    expect(remote.agentDetails).not.toHaveBeenCalled()
    warmAgent('other', undefined)
    expect(remote.agentDetails).toHaveBeenCalledWith('other')
  })
})
