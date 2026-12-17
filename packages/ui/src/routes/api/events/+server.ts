import { isReadable } from '#entities/agent/index.js'
import { agentService } from '#shared/server/agent-service.server.js'
import { mergeAgentEvents } from '#shared/server/events.server.js'
import type { RequestHandler } from './$types'

export const GET: RequestHandler = async () => {
  const service = agentService()
  const agents = (await service.listAgents({ kind: 'working' })).filter((agent) =>
    isReadable(agent.status),
  )
  const stream = mergeAgentEvents(
    agents.map((agent) => ({
      agentId: agent.agentId,
      open: () => service.subscribe(agent.agentId),
    })),
  )
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
    },
  })
}
