export const AGENT_TOOL_NAMES = [
  'current_time',
  'execute_code',
  'create_artifact',
  'read_artifact',
  'list_artifacts',
  'delete_artifact',
  'mcp_registration',
  'contact_agent',
  'contact_status',
  'contact_result',
  'list_contacts',
  'discover_agents',
  'web_search',
  'web_fetch',
  'schedule_task',
  'list_scheduled_tasks',
  'update_scheduled_task',
  'cancel_scheduled_task',
  'send_outbox',
  'create_agent',
  'inspect_agent',
  'read_agent_transcript',
  'update_agent_config',
  'write_agent_skill',
  'manage_agent_schedule',
  'discover_workspaces',
  'workspace_overview',
  'workspace_status',
  'propose_handoff',
  'confirm_handoff',
  'list_handoffs',
] as const

const agentToolNameSet = new Set<string>(AGENT_TOOL_NAMES)

export function isAgentToolName(name: string): boolean {
  return agentToolNameSet.has(name)
}

export const FLEET_READ_TOOL_NAMES = ['inspect_agent', 'read_agent_transcript'] as const
export const FLEET_MUTATION_TOOL_NAMES = [
  'update_agent_config',
  'write_agent_skill',
  'manage_agent_schedule',
] as const
export const FLEET_TOOL_NAMES = [...FLEET_READ_TOOL_NAMES, ...FLEET_MUTATION_TOOL_NAMES] as const

export type FleetReadToolName = (typeof FLEET_READ_TOOL_NAMES)[number]
export type FleetMutationToolName = (typeof FLEET_MUTATION_TOOL_NAMES)[number]
export type FleetToolName = (typeof FLEET_TOOL_NAMES)[number]

export const WORKSPACE_DISCOVERY_TOOLS = [
  'discover_workspaces',
  'workspace_overview',
  'workspace_status',
] as const

export const HANDOFF_TOOLS = ['propose_handoff', 'confirm_handoff', 'list_handoffs'] as const

export const WORK_ALLOWED_TOOLS: ReadonlySet<string> = new Set([
  'current_time',
  'create_artifact',
  'read_artifact',
  'list_artifacts',
  'web_search',
  'web_fetch',
  'skill_read',
  'list_skills',
  'memory_search',
  'send_outbox',
])
