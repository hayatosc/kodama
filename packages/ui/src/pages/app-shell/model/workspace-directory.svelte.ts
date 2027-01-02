import {
  mergeWorkspaceLists,
  replaceWorkspaceOverrides,
  upsertWorkspaceOverride,
  waitingWorkspacesFromSummaries,
} from '#pages/workspace/@x/app-shell.js'
import type { AgentSummary, WorkspaceSummary } from '@kodama/agents/protocol'

interface WorkspaceDirectoryInput {
  workspaces(): readonly WorkspaceSummary[]
  agents(): readonly AgentSummary[]
  routeWorkspaceId(): string | undefined
}

export class WorkspaceDirectoryModel {
  readonly input: WorkspaceDirectoryInput
  overrides = $state<Record<string, WorkspaceSummary>>({})
  pinned = $state<Record<string, boolean>>({})
  pinsLoaded = false

  constructor(input: WorkspaceDirectoryInput) {
    this.input = input
  }

  get memberProfiles() {
    return this.input.agents().map((agent) => ({
      agentId: agent.agentId,
      displayName: agent.displayName,
      ...(agent.avatar === undefined ? {} : { avatar: agent.avatar }),
      status: agent.status,
    }))
  }

  get liveWorkspaces() {
    return mergeWorkspaceLists(this.input.workspaces(), this.overrides, this.memberProfiles)
  }

  get waitingRooms() {
    return waitingWorkspacesFromSummaries(this.liveWorkspaces)
  }

  get waitingWorking() {
    return this.waitingRooms.filter((workspace) => workspace.working).length
  }

  get waitingUnread() {
    return this.waitingRooms.reduce((total, workspace) => total + workspace.unreadCount, 0)
  }

  get sidebarWorkspaces() {
    return this.liveWorkspaces.map((workspace) => ({
      workspaceId: workspace.workspaceId,
      name: workspace.name,
      status: workspace.status,
      unread: workspace.unreadCount,
      working: workspace.working,
      updatedAt: new Date(workspace.updatedAt).toISOString(),
      members: workspace.members,
      pinned: this.pinned[workspace.workspaceId] === true,
    }))
  }

  get routeWorkspaceFound() {
    const routeWorkspaceId = this.input.routeWorkspaceId()
    return (
      routeWorkspaceId !== undefined &&
      this.liveWorkspaces.some((workspace) => workspace.workspaceId === routeWorkspaceId)
    )
  }

  loadPins(): void {
    if (this.pinsLoaded) return
    this.pinsLoaded = true
    try {
      const stored: unknown = JSON.parse(localStorage.getItem('kodama.workspace.pins') ?? '{}')
      if (typeof stored === 'object' && stored !== null && !Array.isArray(stored)) {
        this.pinned = Object.fromEntries(
          Object.entries(stored).filter((entry): entry is [string, boolean] => entry[1] === true),
        )
      }
    } catch {
      this.pinned = {}
    }
  }

  togglePin(workspaceId: string): void {
    const next = { ...this.pinned }
    if (next[workspaceId] === true) delete next[workspaceId]
    else next[workspaceId] = true
    this.pinned = next
    try {
      localStorage.setItem('kodama.workspace.pins', JSON.stringify(next))
    } catch {
      return
    }
  }

  upsert(summary: WorkspaceSummary): void {
    this.overrides = upsertWorkspaceOverride(
      this.overrides,
      summary,
      this.input.workspaces(),
      this.memberProfiles,
    )
  }

  replaceList(workspaces: readonly WorkspaceSummary[]): void {
    this.overrides = replaceWorkspaceOverrides(this.overrides, workspaces, this.memberProfiles)
  }
}
