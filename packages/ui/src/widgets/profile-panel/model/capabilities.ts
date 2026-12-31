import type { AgentTool, ToolPolicy } from './profile.js'

export const CAPABILITIES = [
  { label: 'ウェブ検索・閲覧', names: ['web_search', 'web_fetch'] },
  { label: 'コードの実行', names: ['execute_code'] },
  {
    label: 'ファイルの作成・管理',
    names: ['create_artifact', 'read_artifact', 'list_artifacts', 'delete_artifact'],
  },
  {
    label: '他のエージェントとの連携',
    names: [
      'contact_agent',
      'list_contacts',
      'contact_status',
      'contact_result',
      'discover_agents',
    ],
  },
  {
    label: 'タスクの予約・定期実行',
    names: [
      'schedule_task',
      'list_scheduled_tasks',
      'update_scheduled_task',
      'cancel_scheduled_task',
    ],
  },
  { label: 'エージェントの作成', names: ['create_agent'] },
  {
    label: '他のエージェントの点検・改善・削除',
    names: [
      'inspect_agent',
      'read_agent_transcript',
      'update_agent_config',
      'write_agent_skill',
      'manage_agent_schedule',
      'delete_agent',
    ],
  },
]

export const CONFIRMATIONS = [
  { value: 'standard', label: '重要な操作のみ' },
  { value: 'allow', label: '最小限' },
  { value: 'ask', label: '毎回' },
] as const

export const WRITE_CONFIRMATIONS = [
  { value: 'auto', label: '重要な操作のみ' },
  { value: 'ask', label: '毎回' },
] as const

const grouped = new Set(CAPABILITIES.flatMap(({ names }) => names))

export function capabilityRows(tools: AgentTool[]) {
  return CAPABILITIES.flatMap(({ label, names }) => {
    const members = tools.filter((tool) => !tool.external && names.includes(tool.name))
    if (!members.length) return []
    const count = members.filter((tool) => tool.enabled && tool.policy !== 'deny').length
    return [{ label, names, checked: count > 0, partial: count > 0 && count < members.length }]
  })
}

type Confirmation = (typeof CONFIRMATIONS)[number]['value']

const MANDATORY_APPROVAL_TOOLS = new Set([
  'create_agent',
  'update_agent_config',
  'write_agent_skill',
  'manage_agent_schedule',
  'delete_agent',
])

function policyFor(tool: AgentTool, choice: Confirmation): ToolPolicy {
  if (choice === 'allow' && MANDATORY_APPROVAL_TOOLS.has(tool.name))
    return tool.standardPolicy ?? 'ask'
  return choice === 'standard' ? (tool.standardPolicy ?? 'auto') : choice
}

export function confirmation(tools: AgentTool[]): Confirmation | undefined {
  const rows = tools.filter(
    (tool) => !tool.external && grouped.has(tool.name) && tool.policy !== 'deny',
  )
  if (!rows.length) return undefined
  return CONFIRMATIONS.find(({ value }) =>
    rows.every(
      (tool) =>
        tool.policy === policyFor(tool, value) ||
        (tool.policy === 'ask' && MANDATORY_APPROVAL_TOOLS.has(tool.name)),
    ),
  )?.value
}

export function setConfirmation(tools: AgentTool[], value: string): AgentTool[] {
  const choice = CONFIRMATIONS.find((item) => item.value === value)
  if (!choice) return tools
  return tools.map((tool) =>
    !tool.external && grouped.has(tool.name) && tool.policy !== 'deny'
      ? { ...tool, policy: policyFor(tool, choice.value) }
      : tool,
  )
}

export function toggleCapability(
  tools: AgentTool[],
  names: string[],
  enabled: boolean,
): AgentTool[] {
  const policy = confirmation(tools) ?? 'standard'
  return tools.map((tool) => {
    if (tool.external || !names.includes(tool.name)) return tool
    return {
      ...tool,
      enabled,
      policy: enabled && tool.policy === 'deny' ? policyFor(tool, policy) : tool.policy,
    }
  })
}

export function toggleTool(tools: AgentTool[], name: string, enabled: boolean): AgentTool[] {
  return tools.map((item) =>
    item.name === name
      ? {
          ...item,
          enabled,
          policy: enabled && item.policy === 'deny' ? 'allow' : item.policy,
        }
      : item,
  )
}

export function setWriteConfirmation(tools: AgentTool[], name: string, value: string): AgentTool[] {
  if (value !== 'auto' && value !== 'ask') return tools
  return tools.map((tool) =>
    tool.name === name && tool.external && tool.writeConfirmation
      ? { ...tool, writeConfirmation: value }
      : tool,
  )
}
