/**
 * `GET /api/events`: every readable working agent's `subscribe` events as one SSE stream, for the
 * workspace's single `EventSource`. Authenticated by `hooks.server.ts`.
 *
 * @module
 */

import { isReadable } from '#entities/agent/index.js'
import { agentService } from '#shared/server/agent-service.server.js'
import { mergeAgentEvents } from '#shared/server/events.server.js'
import type { RequestHandler } from './$types'

/** Streams the merged events of every readable working agent. */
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
