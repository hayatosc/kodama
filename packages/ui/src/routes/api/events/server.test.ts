import { describe, expect, it, vi } from 'vite-plus/test'
import type { AgentSummary } from '@kodama/agents/protocol'

vi.mock('#shared/server/agent-service.server.js', () => ({
  agentService: () => ({}),
}))

const { handleEventsRequest } = await import('./+server.js')

interface EventsService {
  listAgents(filter?: { kind: 'working' }): Promise<readonly AgentSummary[]>
  getWorkspace(workspaceId: string): Promise<{ workspaceId: string }>
  subscribe(agentId: string): Promise<ReadableStream<Uint8Array>>
  subscribeWorkspaceDirectory(): Promise<ReadableStream<Uint8Array>>
  subscribeWorkspace(
    workspaceId: string,
    options?: { detail?: boolean },
  ): Promise<ReadableStream<Uint8Array>>
}

function closedStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.close()
    },
  })
}

function service(overrides: Partial<EventsService> = {}): EventsService {
  return {
    listAgents: vi.fn(async () => []),
    getWorkspace: vi.fn(async (workspaceId: string) => ({ workspaceId })),
    subscribe: vi.fn(async () => closedStream()),
    subscribeWorkspaceDirectory: vi.fn(async () => closedStream()),
    subscribeWorkspace: vi.fn(async () => closedStream()),
    ...overrides,
  }
}

describe('GET /api/events', () => {
  it('opens and closes a retryable stream when the initial agent lookup fails', async () => {
    const listAgents = vi.fn(async (): Promise<AgentSummary[]> => {
      throw new Error('rpc_transport_down')
    })
    const subscribe = vi.fn(async () => closedStream())
    const response = await handleEventsRequest(
      service({ listAgents, subscribe }),
      new URL('http://localhost/api/events'),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    expect(await response.text()).toBe(': retry\n\n')
    expect(subscribe).not.toHaveBeenCalled()
  })

  it('opens and closes a retryable stream when a workspace lookup fails transiently', async () => {
    const getWorkspace = vi.fn(async (): Promise<{ workspaceId: string }> => {
      throw new Error('rpc_transport_down')
    })
    const subscribeWorkspace = vi.fn(async () => closedStream())
    const response = await handleEventsRequest(
      service({ getWorkspace, subscribeWorkspace }),
      new URL('http://localhost/api/events?workspaceId=ws-1'),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    expect(await response.text()).toBe(': retry\n\n')
    expect(subscribeWorkspace).not.toHaveBeenCalled()
  })

  it('falls back to directory and agent streams for an unknown workspace id', async () => {
    const getWorkspace = vi.fn(async (): Promise<{ workspaceId: string }> => {
      throw new TypeError('Unknown workspace: missing')
    })
    const subscribeWorkspace = vi.fn(async () => closedStream())
    const subscribeWorkspaceDirectory = vi.fn(async () => closedStream())
    const response = await handleEventsRequest(
      service({ getWorkspace, subscribeWorkspace, subscribeWorkspaceDirectory }),
      new URL('http://localhost/api/events?workspaceId=missing'),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    expect(subscribeWorkspaceDirectory).toHaveBeenCalledTimes(1)
    expect(subscribeWorkspace).not.toHaveBeenCalled()
    await response.text()
  })
})
