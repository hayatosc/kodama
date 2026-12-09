/** Intersection of held tool permissions; publishing other settings still waits for idle. @module */
import type { AgentSettings } from '../../protocol.ts'

/** Only tool authorization fields participate in the pending ceiling. */
export type ToolPermissions = Pick<AgentSettings, 'tools' | 'toolPolicy' | 'mcp' | 'memoryPolicy'>

/** Creating an agent requires operator approval unless its policy explicitly says otherwise. */
export function defaultToolPolicy(name: string): 'ask' | 'allow' {
  return name === 'create_agent' ? 'ask' : 'allow'
}

const priority = { allow: 0, auto: 1, ask: 2, deny: 3 }

/** Keep only permissions granted by both versions, including the exact account and MCP definition. */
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
