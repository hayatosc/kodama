import { agentService } from '#shared/server/agent-service.server.js'
import { handleEventsRequest } from './handle.js'
import type { RequestHandler } from './$types'

export const GET: RequestHandler = async ({ url }) => handleEventsRequest(agentService(), url)
