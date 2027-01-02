import type { AgentSettings } from '../../../protocol.ts'
import { defaultToolPolicy, highRiskTools } from '../runtime/tool-permissions.ts'
import { WORKSPACE_DISCOVERY_TOOLS } from '../../../protocol/tool-policy.ts'
import { HANDOFF_TOOLS } from '../../../protocol/tool-policy.ts'

export type ToolRisk = 'low' | 'high'

export const OWNER_CHECKED_TOOLS = new Set<string>([...WORKSPACE_DISCOVERY_TOOLS, ...HANDOFF_TOOLS])

export const LOW_RISK_TOOLS = new Set([
  'current_time',
  'web_search',
  'web_fetch',
  'list_contacts',
  'contact_status',
  'contact_result',
  'discover_agents',
  ...WORKSPACE_DISCOVERY_TOOLS,
  ...HANDOFF_TOOLS,
  'list_scheduled_tasks',
  'list_artifacts',
  'read_artifact',
  'runtime_info',
  'get_usage',
  'list_approvals',
  'approval_status',
  'memory_list',
  'list_skills',
  'memory_job_status',
  'memory_search',
  'history_search',
  'remember',
  'skill_read',
  'task_read',
  'task_write',
  'send_outbox',
  'execute_code',
  'contact_agent',
  'create_artifact',
  'schedule_task',
  'update_scheduled_task',
  'cancel_scheduled_task',
])

export function classifyToolRisk(
  toolName: string,
  _args: unknown,
  isReadOnlyMcp?: boolean,
): ToolRisk {
  if (LOW_RISK_TOOLS.has(toolName)) return 'low'
  if (highRiskTools.has(toolName)) return 'high'
  if (toolName.startsWith('mcp_')) {
    return isReadOnlyMcp === true ? 'low' : 'high'
  }
  return 'high'
}

export function needsApproval(
  settings: AgentSettings | undefined,
  name: string,
  automaticMcpWrite = false,
): boolean {
  const policy = settings?.toolPolicy?.[name] ?? defaultToolPolicy(name)
  if (policy === 'ask') return true
  const selected = settings?.mcp?.find((tool) => tool.modelName === name)
  if (selected) return selected.readOnly === false && !automaticMcpWrite
  return policy === 'auto' && classifyToolRisk(name, undefined) === 'high'
}
