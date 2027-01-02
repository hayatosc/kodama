import type { AgentSummary } from '@kodama/agents/protocol'

export function registryRevision(
  saves: number,
  rows: readonly (AgentSummary | undefined)[],
): string {
  const keys = rows.map((row) =>
    row
      ? [row.agentId, row.updatedAt, row.status, row.desiredVersion, row.appliedVersion].join(':')
      : '-',
  )
  return [saves, ...keys].join('\n')
}
