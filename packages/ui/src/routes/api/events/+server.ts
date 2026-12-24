import { isReadable } from '#entities/agent/index.js'
import { agentService } from '#shared/server/agent-service.server.js'
import {
  agentFrame,
  mergeEventStreams,
  workspaceFrame,
  type ServerEventSource,
} from '#shared/server/events.server.js'
import type { RequestHandler } from './$types'

export const GET: RequestHandler = async ({ url }) => {
  const service = agentService()
  const agents = (await service.listAgents({ kind: 'working' })).filter((agent) =>
    isReadable(agent.status),
  )
  const requestedWorkspaceId = url.searchParams.get('workspaceId')
  let selectedId: string | undefined
  if (requestedWorkspaceId !== null) {
    try {
      selectedId = (await service.getWorkspace(requestedWorkspaceId)).workspaceId
    } catch (failure) {
      if (failure instanceof TypeError && failure.message.startsWith('Unknown workspace:')) {
        selectedId = undefined
      } else {
        throw failure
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
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
    },
  })
}
