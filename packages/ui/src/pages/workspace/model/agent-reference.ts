export function resolveTarget<Row extends { agentId: string }>(
  agents: readonly Row[],
  target: string | undefined,
): Row | undefined {
  if (!target || target.length < 4) return undefined
  const ref = target.toLowerCase()
  const matches = agents.filter((agent) => agent.agentId.startsWith(ref))
  return matches.length === 1 ? matches[0] : undefined
}
