/**
 * `GET /oauth/mcp-client.json`: public OAuth 2.1 Client ID Metadata Document served directly
 * from `AgentService.mcpAuth({ operation: 'metadata' })`. Returns 404 when `KODAMA_UI_ORIGIN` is
 * unconfigured.
 *
 * @module
 */

import * as v from 'valibot'
import { McpClientDocumentSchema } from '#shared/lib/mcp.js'
import { agentService } from '#shared/server/agent-service.server.js'
import type { RequestHandler } from './$types'

export const GET = (async () => {
  try {
    const raw = await agentService().mcpAuth({ operation: 'metadata' })
    const document = v.parse(McpClientDocumentSchema, raw)
    return new Response(JSON.stringify(document), {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    })
  } catch (failure) {
    if (
      failure instanceof Error &&
      (failure.message === 'mcp_ui_origin_invalid' || failure.message === 'mcp_endpoint_invalid')
    ) {
      return Response.json(
        { error: 'mcp_ui_origin_unconfigured' },
        {
          status: 404,
          headers: {
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          },
        },
      )
    }
    throw failure
  }
}) satisfies RequestHandler
