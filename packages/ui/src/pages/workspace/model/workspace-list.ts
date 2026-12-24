import type { WorkspaceSummary } from '@kodama/agents/protocol'

function newest(
  current: WorkspaceSummary | undefined,
  incoming: WorkspaceSummary,
): WorkspaceSummary {
  if (current !== undefined && incoming.revision < current.revision) return current
  return incoming
}

export function upsertWorkspaceOverride(
  overrides: Readonly<Record<string, WorkspaceSummary>>,
  summary: WorkspaceSummary,
  registry: readonly WorkspaceSummary[] = [],
): Record<string, WorkspaceSummary> {
  const override = overrides[summary.workspaceId]
  const registryRow = registry.find((workspace) => workspace.workspaceId === summary.workspaceId)
  let next = newest(override, summary)
  if (registryRow !== undefined && registryRow.revision > next.revision) next = registryRow
  return { ...overrides, [summary.workspaceId]: next }
}

export function replaceWorkspaceOverrides(
  overrides: Readonly<Record<string, WorkspaceSummary>>,
  list: readonly WorkspaceSummary[],
): Record<string, WorkspaceSummary> {
  const next: Record<string, WorkspaceSummary> = {}
  for (const workspace of list) next[workspace.workspaceId] = workspace
  for (const [workspaceId, existing] of Object.entries(overrides)) {
    const incoming = next[workspaceId]
    if (incoming === undefined || existing.revision > incoming.revision) {
      next[workspaceId] = existing
    }
  }
  return next
}

export function mergeWorkspaceLists(
  registry: readonly WorkspaceSummary[],
  overrides: Readonly<Record<string, WorkspaceSummary>>,
): WorkspaceSummary[] {
  const merged: Record<string, WorkspaceSummary> = {}
  for (const workspace of registry) merged[workspace.workspaceId] = workspace
  for (const workspace of Object.values(overrides)) {
    merged[workspace.workspaceId] = newest(merged[workspace.workspaceId], workspace)
  }
  return Object.values(merged)
}
