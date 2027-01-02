import { arr, int, obj, oneOf, opt, str, type Static } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import type { ToolExecutionApi } from '@earendil-works/pi-durable'
import type { Context } from '@earendil-works/chord/context'
import { MCP_TOOL_LIMIT } from '../../../protocol.ts'
import { isUuid } from '../../../shared/uuid.ts'
import { mcpEndpoint } from '../connection/transport.ts'

export const MCP_PROPOSAL_PAGE_SIZE = 10
export const MCP_LAST_PROPOSAL_PAGE = Math.ceil(MCP_TOOL_LIMIT / MCP_PROPOSAL_PAGE_SIZE) - 1

const parameters = obj({
  operation: oneOf(['register', 'status', 'connect', 'discover', 'assign']),
  name: opt(str({ maxLength: 128 })),
  endpoint: opt(str({ maxLength: 2048 })),
  serverId: opt(str()),
  proposalId: opt(str()),
  toolIds: opt(arr(str(), { maxItems: MCP_TOOL_LIMIT })),
  agentId: opt(str()),
  page: opt(int({ minimum: 0, maximum: MCP_LAST_PROPOSAL_PAGE })),
})
export type McpRegistrationInput = Static<typeof parameters>
export type McpRegistrationCall = (
  input: McpRegistrationInput,
  api: ToolExecutionApi,
  context: Context,
) => Promise<unknown>
export type McpInstruction =
  | { operation: 'register'; name: string; endpoint?: string }
  | { operation: 'assign'; proposalId: string; toolIds: string[]; agentId: string }

export function parseMcpInstruction(text: string): McpInstruction | undefined {
  const register = /^\/mcp register ([^\s"'<>`]{1,128})(?: (https:\/\/[^\s]+))?$/u.exec(text)
  if (register?.[1]) {
    try {
      return {
        operation: 'register',
        name: register[1],
        ...(register[2] ? { endpoint: mcpEndpoint(register[2]) } : {}),
      }
    } catch {
      return undefined
    }
  }
  const assign = /^\/mcp assign ([a-f0-9-]+) ([a-f0-9,-]+) ([a-f0-9-]+)$/u.exec(text)
  if (!assign?.[1] || !assign[2] || !assign[3]) return undefined
  const toolIds = assign[2].split(',').sort()
  if (
    !isUuid(assign[1]) ||
    !isUuid(assign[3]) ||
    !toolIds.length ||
    toolIds.length > MCP_TOOL_LIMIT ||
    toolIds.some((id) => !isUuid(id)) ||
    new Set(toolIds).size !== toolIds.length
  )
    return undefined
  return { operation: 'assign', proposalId: assign[1], toolIds, agentId: assign[3] }
}

export function createMcpRegistrationTool(call?: McpRegistrationCall) {
  return defineTool({
    name: 'mcp_registration',
    replay: 'unsafe',
    description:
      'Delegated requests may check MCP status. All changes require explicit authenticated direct-operator instructions. Ask for `/mcp register NAME HTTPS_ENDPOINT` (or an existing unique NAME). Never search or guess endpoints. Show the host selection proposal and require `/mcp assign PROPOSAL_ID TOOL_ID,TOOL_ID AGENT_UUID`; this confirms selected tools for read-only use. An OK or OAuth consent is not assignment. Never ask for tokens in chat.',
    parameters,
    execute: async (input, api, context) => {
      if (!call) throw new Error('mcp_registration_unavailable')
      return { output: [{ type: 'text', text: JSON.stringify(await call(input, api, context)) }] }
    },
  })
}
