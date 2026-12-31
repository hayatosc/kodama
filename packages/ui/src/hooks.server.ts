import { dev } from '$app/env'
import { accessSettings } from '#shared/server/agent-service.server.js'
import { authenticateHookRequest } from '#shared/server/mcp-oauth.server.js'
import type { Handle } from '@sveltejs/kit/hooks'

export const handle: Handle = async ({ event, resolve }) => {
  if (event.route.id === '/api/reviewer' && event.request.method === 'POST') return resolve(event)
  return authenticateHookRequest(event, () => resolve(event), accessSettings(), { dev })
}
