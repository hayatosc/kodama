import type { WorkspaceMemberView, WorkspaceSummary } from '@kodama/agents/protocol'

export type WorkspaceMemberProfile = Pick<
  WorkspaceMemberView,
  'agentId' | 'displayName' | 'avatar' | 'status'
>

function withMemberProfiles(
  summary: WorkspaceSummary,
  profiles: readonly WorkspaceMemberProfile[] | undefined,
): WorkspaceSummary {
  if (profiles === undefined || profiles.length === 0) return summary
  const byId = new Map(profiles.map((profile) => [profile.agentId, profile]))
  return {
    ...summary,
    members: summary.members.map((member) => {
      const profile = byId.get(member.agentId)
      if (profile === undefined) return member
      const next = {
        ...member,
        displayName: profile.displayName,
        status: profile.status,
      }
      if (profile.avatar === undefined) delete next.avatar
      else next.avatar = profile.avatar
      return next
    }),
  }
}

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
  profiles?: readonly WorkspaceMemberProfile[],
): Record<string, WorkspaceSummary> {
  const override = overrides[summary.workspaceId]
  const registryRow = registry.find((workspace) => workspace.workspaceId === summary.workspaceId)
  let next = newest(override, summary)
  if (registryRow !== undefined && registryRow.revision > next.revision) next = registryRow
  return { ...overrides, [summary.workspaceId]: withMemberProfiles(next, profiles) }
}

export function replaceWorkspaceOverrides(
  overrides: Readonly<Record<string, WorkspaceSummary>>,
  list: readonly WorkspaceSummary[],
  profiles?: readonly WorkspaceMemberProfile[],
): Record<string, WorkspaceSummary> {
  const next: Record<string, WorkspaceSummary> = {}
  for (const workspace of list) next[workspace.workspaceId] = workspace
  for (const [workspaceId, existing] of Object.entries(overrides)) {
    const incoming = next[workspaceId]
    if (incoming === undefined || existing.revision > incoming.revision) {
      next[workspaceId] = existing
    }
  }
  for (const [workspaceId, workspace] of Object.entries(next)) {
    next[workspaceId] = withMemberProfiles(workspace, profiles)
  }
  return next
}

export function mergeWorkspaceLists(
  registry: readonly WorkspaceSummary[],
  overrides: Readonly<Record<string, WorkspaceSummary>>,
  profiles?: readonly WorkspaceMemberProfile[],
): WorkspaceSummary[] {
  const merged: Record<string, WorkspaceSummary> = {}
  for (const workspace of registry) merged[workspace.workspaceId] = workspace
  for (const workspace of Object.values(overrides)) {
    merged[workspace.workspaceId] = newest(merged[workspace.workspaceId], workspace)
  }
  return Object.values(merged).map((workspace) => withMemberProfiles(workspace, profiles))
}

export function waitingWorkspacesFromSummaries(
  summaries: readonly WorkspaceSummary[],
  blocked: readonly string[] = [],
): WorkspaceSummary[] {
  return summaries.filter(
    (workspace) =>
      workspace.status === 'active' &&
      (workspace.working || workspace.unreadCount > 0 || blocked.includes(workspace.workspaceId)),
  )
}
