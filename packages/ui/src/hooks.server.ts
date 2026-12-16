/**
 * Every request is authenticated with Cloudflare Access before a page, a remote function, or a
 * stream can reach `AgentService`.
 *
 * @module
 */

import { dev } from '$app/env'
import { AccessError, authenticate } from '#shared/lib/access.js'
import { accessSettings } from '#shared/server/agent-service.server.js'
import type { Handle } from '@sveltejs/kit/hooks'

/** Rejects requests without a valid Access token, then resolves them with the operator in `locals`. */
export const handle: Handle = async ({ event, resolve }) => {
  try {
    event.locals.operator = await authenticate(event.request, accessSettings(), { dev })
  } catch (error) {
    if (error instanceof AccessError) return new Response(error.message, { status: 403 })
    throw error
  }
  return resolve(event)
}
