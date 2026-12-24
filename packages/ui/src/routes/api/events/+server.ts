import { isReadable } from '#entities/agent/index.js'
import { agentService } from '#shared/server/agent-service.server.js'
import {
  agentFrame,
  mergeEventStreams,
  workspaceFrame,
  type ServerEventSource,
} from '#shared/server/events.server.js'
import type { RequestHandler } from './$types'
import type { AgentSummary } from '@kodama/agents/protocol'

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

const STREAM_HEADERS = {
  'content-type': 'text/event-stream',
  'cache-control': 'no-cache, no-transform',
  'x-accel-buffering': 'no',
}

function retryableResponse(): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(': retry\n\n'))
      controller.close()
    },
  })
  return new Response(stream, { headers: STREAM_HEADERS })
}

export async function handleEventsRequest(service: EventsService, url: URL): Promise<Response> {
  let agents
  try {
    agents = (await service.listAgents({ kind: 'working' })).filter((agent) =>
      isReadable(agent.status),
    )
  } catch {
    return retryableResponse()
  }
  const requestedWorkspaceId = url.searchParams.get('workspaceId')
  let selectedId: string | undefined
  if (requestedWorkspaceId !== null) {
    try {
      selectedId = (await service.getWorkspace(requestedWorkspaceId)).workspaceId
    } catch (failure) {
      if (failure instanceof TypeError && failure.message.startsWith('Unknown workspace:')) {
        selectedId = undefined
      } else {
        return retryableResponse()
      }
    }
  }
  const sources: ServerEventSource[] = [
    ...agents.map((agent) => ({
      label: agent.agentId,
      logPrefix: 'Agent event stream failed',
      open: () => service.subscribe(agent.agentId),
      encode: (frame: { event: string; data: string }) => agentFrame(agent.agentId, frame.data),
    })),
    {
      label: 'workspace-directory',
      logPrefix: 'Workspace directory stream failed',
      open: () => service.subscribeWorkspaceDirectory(),
      encode: (frame: { event: string; data: string }) => workspaceFrame(frame.data),
    },
    ...(selectedId === undefined
      ? []
      : [
          {
            label: selectedId,
            logPrefix: 'Workspace event stream failed',
            open: () => service.subscribeWorkspace(selectedId, { detail: true }),
            encode: (frame: { event: string; data: string }) => workspaceFrame(frame.data),
          },
        ]),
  ]
  const stream = mergeEventStreams(sources)
  return new Response(stream, { headers: STREAM_HEADERS })
}

export const GET: RequestHandler = async ({ url }) => handleEventsRequest(agentService(), url)
