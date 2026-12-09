/** When the workspace's observations call for the settings reads to run again. @module */
import type { AgentSummary } from '@kodama/agents/protocol'

/**
 * A value that changes only when a save lands or a registry row changes. The workspace replaces
 * its rows on every poll, so the rows are compared by the fields a change touches; applying a
 * version moves `appliedVersion` without moving `updatedAt`.
 */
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
