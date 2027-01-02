import * as v from 'valibot'
import {
  McpDiscoveryOutcomeSchema,
  McpSyncOutcomeSchema,
  McpUuid,
  type McpDiscoveryOutcome,
  type McpSyncOutcome,
} from './schemas.js'

/** Fixed closed-set outcomes shown on `/auth/mcp/result`; never carries external text. */
export const MCP_CALLBACK_OUTCOMES = [
  'completed',
  'denied',
  'invalid_callback',
  'binding_changed',
  'consumed',
  'scope_changed',
  'reauth_required',
  'failed',
] as const

export type McpCallbackOutcome = (typeof MCP_CALLBACK_OUTCOMES)[number]

const McpCallbackOutcomeSchema = v.picklist(MCP_CALLBACK_OUTCOMES)

/** Parse `/auth/mcp/result` query params strictly against closed outcome enums. */
export function parseMcpCallbackResult(searchParams: Pick<URLSearchParams, 'get'>): {
  outcome: McpCallbackOutcome
  transactionId?: string
  discovery?: McpDiscoveryOutcome
  sync?: McpSyncOutcome
} {
  const parsedOutcome = v.safeParse(McpCallbackOutcomeSchema, searchParams.get('outcome'))
  const outcome = parsedOutcome.success ? parsedOutcome.output : 'failed'
  const parsedTx = v.safeParse(McpUuid, searchParams.get('tx'))
  const transactionId = parsedTx.success ? parsedTx.output : undefined
  if (outcome !== 'completed') return { outcome, ...(transactionId ? { transactionId } : {}) }
  const parsedDiscovery = v.safeParse(McpDiscoveryOutcomeSchema, searchParams.get('discovery'))
  const parsedSync = v.safeParse(McpSyncOutcomeSchema, searchParams.get('sync'))
  return {
    outcome,
    ...(transactionId ? { transactionId } : {}),
    ...(parsedDiscovery.success ? { discovery: parsedDiscovery.output } : {}),
    ...(parsedSync.success ? { sync: parsedSync.output } : {}),
  }
}

export const MCP_OAUTH_BROADCAST_CHANNEL = 'kodama:mcp-oauth'

export const McpOAuthBroadcastSchema = v.object({
  type: v.literal('kodama:mcp-oauth-result'),
  transactionId: McpUuid,
  outcome: McpCallbackOutcomeSchema,
  discovery: v.optional(McpDiscoveryOutcomeSchema),
  sync: v.optional(McpSyncOutcomeSchema),
})

export type McpOAuthBroadcast = v.InferOutput<typeof McpOAuthBroadcastSchema>
