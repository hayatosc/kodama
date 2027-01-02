/** Safely extract the external description string from a reviewed `definitionJson` payload. */
export function mcpToolDescription(definitionJson: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(definitionJson)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'description' in parsed &&
      typeof parsed.description === 'string'
    ) {
      const trimmed = parsed.description.trim()
      return trimmed.length > 0 ? trimmed : undefined
    }
    return undefined
  } catch {
    return undefined
  }
}

const MCP_MODEL_NAME = /^mcp_[a-f0-9]{20}_[a-f0-9]{20}$/u

export type McpToolDisplayMap = Readonly<Record<string, { serverName: string; remoteName: string }>>

const TOOL_DISPLAY_NAMES: Record<string, string> = {
  discover_workspaces: 'ワークスペースを探す',
  workspace_overview: 'ワークスペースの概要',
  workspace_status: 'ワークスペースの状態',
  propose_handoff: 'ワークスペースへの提案',
  confirm_handoff: '提案の確定',
  list_handoffs: '提案と受領の確認',
}

export function formatToolDisplayName(name: string, mcpTools?: McpToolDisplayMap): string {
  const mapped = mcpTools?.[name]
  if (mapped) return `${mapped.serverName} / ${mapped.remoteName}`
  if (MCP_MODEL_NAME.test(name)) return 'MCP ツール'
  return TOOL_DISPLAY_NAMES[name] ?? name
}

const MCP_TOOL_REJECTION_WORDS: Record<string, string> = {
  unsupported_definition: '非対応の定義',
}

export function formatMcpRejection(rejection: string): string {
  return MCP_TOOL_REJECTION_WORDS[rejection] ?? '非対応'
}
