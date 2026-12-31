import { describe, expect, it, vi } from 'vite-plus/test'
import type { EventsService } from './handle.js'
import type { AgentSummary } from '@kodama/agents/protocol'

vi.mock('#shared/server/agent-service.server.js', () => ({
  agentService: () => ({}),
}))

const { handleEventsRequest } = await import('./handle.js')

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
      new URL('http://localhost/api/events?workspaceId=00000000-0000-7000-8000-000000000001'),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    expect(await response.text()).toBe(': retry\n\n')
    expect(subscribeWorkspace).not.toHaveBeenCalled()
  })

  it('skips workspace lookup for invalid or empty workspace ids', async () => {
    for (const workspaceId of [
      '',
      'missing',
      'not-a-uuid',
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-7000-8000-00000000000A',
    ]) {
      const getWorkspace = vi.fn(async (id: string) => ({ workspaceId: id }))
      const subscribeWorkspaceDirectory = vi.fn(async () => closedStream())
      const subscribeWorkspace = vi.fn(async () => closedStream())
      const response = await handleEventsRequest(
        service({ getWorkspace, subscribeWorkspaceDirectory, subscribeWorkspace }),
        new URL(`http://localhost/api/events?workspaceId=${encodeURIComponent(workspaceId)}`),
      )
      expect(response.status).toBe(200)
      expect(getWorkspace).not.toHaveBeenCalled()
      expect(subscribeWorkspaceDirectory).toHaveBeenCalledTimes(1)
      expect(subscribeWorkspace).not.toHaveBeenCalled()
      await response.text()
    }
  })

  it('falls back to directory and agent streams for an unknown workspace id', async () => {
    const getWorkspace = vi.fn(async (): Promise<{ workspaceId: string }> => {
      throw new TypeError('Unknown workspace: missing')
    })
    const subscribeWorkspace = vi.fn(async () => closedStream())
    const subscribeWorkspaceDirectory = vi.fn(async () => closedStream())
    const response = await handleEventsRequest(
      service({ getWorkspace, subscribeWorkspace, subscribeWorkspaceDirectory }),
      new URL('http://localhost/api/events?workspaceId=00000000-0000-7000-8000-000000000001'),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    expect(subscribeWorkspaceDirectory).toHaveBeenCalledTimes(1)
    expect(subscribeWorkspace).not.toHaveBeenCalled()
    await response.text()
  })

  it('recovers on the next request after a transient workspace lookup failure', async () => {
    let fail = true
    const getWorkspace = vi.fn(async (workspaceId: string): Promise<{ workspaceId: string }> => {
      if (fail) throw new Error('rpc_transport_down')
      return { workspaceId }
    })
    const subscribeWorkspace = vi.fn(async () => closedStream())
    const svc = service({ getWorkspace, subscribeWorkspace })
    const url = new URL(
      'http://localhost/api/events?workspaceId=00000000-0000-7000-8000-000000000001',
    )
    const first = await handleEventsRequest(svc, url)
    expect(await first.text()).toBe(': retry\n\n')
    expect(subscribeWorkspace).not.toHaveBeenCalled()
    fail = false
    const second = await handleEventsRequest(svc, url)
    expect(second.status).toBe(200)
    expect(second.headers.get('content-type')).toBe('text/event-stream')
    expect(subscribeWorkspace).toHaveBeenCalledWith('00000000-0000-7000-8000-000000000001', {
      detail: true,
    })
    await second.text()
  })
})
