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
  const workspaces = await service.listWorkspaces()
  const requestedWorkspaceId = url.searchParams.get('workspaceId')
  const selected = workspaces.find((workspace) => workspace.workspaceId === requestedWorkspaceId)
  const sources: ServerEventSource[] = [
    ...agents.map((agent) => ({
      label: agent.agentId,
      logPrefix: 'Agent event stream failed',
      open: () => service.subscribe(agent.agentId),
      encode: (frame: { event: string; data: string }) => agentFrame(agent.agentId, frame.data),
    })),
    ...workspaces
      .filter((workspace) => workspace.workspaceId !== selected?.workspaceId)
      .map((workspace) => ({
        label: workspace.workspaceId,
        logPrefix: 'Workspace event stream failed',
        open: () => service.subscribeWorkspace(workspace.workspaceId, { detail: false }),
        encode: (frame: { event: string; data: string }) => workspaceFrame(frame.data),
      })),
    ...(selected === undefined
      ? []
      : [
          {
            label: selected.workspaceId,
            logPrefix: 'Workspace event stream failed',
            open: () => service.subscribeWorkspace(selected.workspaceId, { detail: true }),
            encode: (frame: { event: string; data: string }) => workspaceFrame(frame.data),
          },
        ]),
  ]
  const stream = mergeEventStreams(sources, {
    initialFrames: [workspaceFrame(JSON.stringify({ type: 'list', workspaces }))],
  })
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
    },
  })
}
