const ID_REFERENCE = /^[0-9a-f-]{4,36}$/iu

/** The agent a tool call names: by its ID, a unique ID prefix, or a name only one agent has. */
export function resolveTarget<Row extends { agentId: string; displayName: string }>(
  agents: readonly Row[],
  target: string | undefined,
): Row | undefined {
  const ref = target?.trim()
  if (!ref) return undefined
  const named = agents.filter((agent) => agent.displayName === ref)
  const matches =
    named.length > 0 || !ID_REFERENCE.test(ref)
      ? named
      : agents.filter((agent) => agent.agentId.startsWith(ref.toLowerCase()))
  return matches.length === 1 ? matches[0] : undefined
}

/** The name a tool call used for an agent, or undefined when it used an ID, which is never shown. */
export function writtenName(target: string): string | undefined {
  return target && !ID_REFERENCE.test(target) ? target : undefined
}
