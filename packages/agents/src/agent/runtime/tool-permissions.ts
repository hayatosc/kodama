import type { AgentSettings } from '../../protocol.ts'
import { FLEET_MUTATION_TOOL_NAMES, isFleetMutationTool } from '../../tools/fleet.ts'

export type ToolPermissions = Pick<AgentSettings, 'tools' | 'toolPolicy' | 'mcp' | 'memoryPolicy'>

export function defaultToolPolicy(name: string): 'ask' | 'auto' | 'allow' {
  if (name === 'read_agent_transcript' || name === 'create_agent') return 'auto'
  return name === 'delete_artifact' || isFleetMutationTool(name) ? 'ask' : 'allow'
}

export const workingExtensionTools = new Set([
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
  'task_write',
  'task_read',
])

const priority = { allow: 0, auto: 1, ask: 2, deny: 3 }

export const highRiskTools = new Set([
  'delete_artifact',
  'mcp_registration',
  'create_agent',
  ...FLEET_MUTATION_TOOL_NAMES,
])

/** Tools that run without an approval only when the operator asked for exactly that. */
const REQUESTABLE_TOOLS = new Set([
  'update_agent_config',
  'manage_agent_schedule',
  'read_agent_transcript',
  'delete_artifact',
  'create_agent',
])

function effectivePriority(settings: AgentSettings, name: string) {
  const policy = settings.toolPolicy?.[name] ?? defaultToolPolicy(name)
  return policy === 'auto'
    ? REQUESTABLE_TOOLS.has(name)
      ? priority.auto
      : highRiskTools.has(name)
        ? priority.ask
        : priority.allow
    : priority[policy]
}

export function runsFreely(settings: AgentSettings, name: string): boolean {
  return settings.tools.includes(name) && effectivePriority(settings, name) < priority.ask
}

export function expandsPermissions(parent: AgentSettings, child: AgentSettings): boolean {
  return (
    child.model.provider !== parent.model.provider ||
    child.model.modelId !== parent.model.modelId ||
    child.sharedSpaces.some((space) => !parent.sharedSpaces.includes(space)) ||
    (child.memoryPolicy.remember && !parent.memoryPolicy.remember) ||
    (child.memoryPolicy.extract && !parent.memoryPolicy.extract) ||
    child.tools.some((name) => !parent.tools.includes(name)) ||
    [...child.tools, ...workingExtensionTools].some(
      (name) => effectivePriority(child, name) < effectivePriority(parent, name),
    )
  )
}

export function narrowToolPermissions(
  current: ToolPermissions,
  next: ToolPermissions,
): ToolPermissions {
  const policy = Object.fromEntries(
    [
      ...new Set([...Object.keys(current.toolPolicy ?? {}), ...Object.keys(next.toolPolicy ?? {})]),
    ].map((name) => {
      const a = current.toolPolicy?.[name] ?? defaultToolPolicy(name)
      const b = next.toolPolicy?.[name] ?? defaultToolPolicy(name)
      return [name, priority[a] >= priority[b] ? a : b] as const
    }),
  )
  const mcp = current.mcp?.filter((a) =>
    next.mcp?.some(
      (b) =>
        a.modelName === b.modelName &&
        a.toolId === b.toolId &&
        a.digest === b.digest &&
        a.serverId === b.serverId &&
        a.serverRevision === b.serverRevision &&
        a.credentialId === b.credentialId &&
        (a.readOnly !== false) === (b.readOnly !== false),
    ),
  )
  return {
    tools: current.tools.filter(
      (name) =>
        next.tools.includes(name) &&
        (!current.mcp?.some((tool) => tool.modelName === name) ||
          mcp?.some((tool) => tool.modelName === name)),
    ),
    toolPolicy: policy,
    mcp: mcp ?? [],
    memoryPolicy: {
      ...current.memoryPolicy,
      remember: current.memoryPolicy.remember && next.memoryPolicy.remember,
    },
  }
}
