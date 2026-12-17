/**
 * Every request is authenticated with Cloudflare Access before a page, a remote function, or a
 * stream can reach `AgentService`.
 *
 * @module
 */

import { dev } from '$app/env'
import { accessSettings } from '#shared/server/agent-service.server.js'
import { authenticateHookRequest } from '#shared/server/mcp-oauth.server.js'
import type { Handle } from '@sveltejs/kit/hooks'

/** Rejects requests without a valid Access token, then resolves them with the operator in `locals`. */
export const handle: Handle = async ({ event, resolve }) =>
  authenticateHookRequest(event, () => resolve(event), accessSettings(), { dev })
