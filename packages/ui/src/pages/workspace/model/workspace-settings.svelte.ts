import { singleMemberReplacementNeeded } from '#entities/workspace/index.js'
import { formatFailureReason } from '#shared/api/failure.js'
import { toast } from '#shared/ui/toast/index.js'
import {
  archiveWorkspace,
  changeWorkspaceMembers,
  restoreWorkspace,
  setWorkspaceMemberParticipation,
  updateWorkspace,
} from '#widgets/app-shell/index.js'
import type { createWorkspaceRoomState } from '#entities/workspace/index.js'
import type { AgentSummary, WorkspaceMemberView, WorkspaceView } from '@kodama/agents/protocol'

type WorkspaceRoom = ReturnType<typeof createWorkspaceRoomState>

interface WorkspaceSettingsDeps {
  workspaceId: () => string
  workspace: () => WorkspaceView | undefined
  archived: () => boolean
  agents: () => readonly AgentSummary[]
  refreshAgents: () => (() => Promise<AgentSummary[]>) | undefined
  room: () => WorkspaceRoom
  onupdated: () => (() => void) | undefined
  isDisposed: () => boolean
  resetRecipients: () => void
}

export class WorkspaceSettingsState {
  readonly #deps: WorkspaceSettingsDeps
  editOpen = $state(false)
  editBase = $state.raw({ name: '', instructions: '' })
  editName = $state('')
  editInstructions = $state('')
  saving = $state(false)

  constructor(deps: WorkspaceSettingsDeps) {
    this.#deps = deps
  }

  openEdit(): void {
    const workspace = this.#deps.workspace()
    if (workspace === undefined) return
    this.editBase = { name: workspace.name, instructions: workspace.instructions }
    this.editName = this.editBase.name
    this.editInstructions = this.editBase.instructions
    this.editOpen = true
  }

  async saveEdit(): Promise<void> {
    const id = this.#deps.workspaceId()
    const workspace = this.#deps.workspace()
    if (workspace === undefined || this.saving) return
    const change = {
      ...(this.editName.trim() === this.editBase.name ? {} : { name: this.editName }),
      ...(this.editInstructions === this.editBase.instructions
        ? {}
        : { instructions: this.editInstructions }),
    }
    if (Object.keys(change).length === 0) {
      this.editOpen = false
      return
    }
    this.saving = true
    try {
      const updated = await updateWorkspace({
        workspaceId: id,
        requestId: crypto.randomUUID(),
        ...change,
      })
      this.#deps.room().setWorkspace(updated)
      if (this.#deps.room().workspaceId === id) this.editOpen = false
      this.#deps.onupdated()?.()
    } catch (error) {
      toast('ワークスペースを更新できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    } finally {
      this.saving = false
    }
  }

  async toggleArchive(): Promise<void> {
    const id = this.#deps.workspaceId()
    const wasArchived = this.#deps.archived()
    if (this.#deps.workspace() === undefined || this.saving) return
    this.saving = true
    try {
      const updated = wasArchived
        ? await restoreWorkspace({ workspaceId: id, requestId: crypto.randomUUID() })
        : await archiveWorkspace({ workspaceId: id, requestId: crypto.randomUUID() })
      this.#deps.room().setWorkspace(updated)
      this.#deps.resetRecipients()
      this.#deps.onupdated()?.()
    } catch (error) {
      toast(
        wasArchived
          ? 'ワークスペースを復元できませんでした'
          : 'ワークスペースをアーカイブできませんでした',
        {
          description: formatFailureReason(error),
          variant: 'destructive',
        },
      )
    } finally {
      this.saving = false
    }
  }

  async saveMembers(memberIds: string[]): Promise<void> {
    const id = this.#deps.workspaceId()
    const workspace = this.#deps.workspace()
    if (workspace === undefined || this.saving) return
    this.saving = true
    try {
      const updated = await changeWorkspaceMembers({
        workspaceId: id,
        requestId: crypto.randomUUID(),
        memberIds,
        expectedMemberIds: workspace.members.map((member) => member.agentId),
      })
      this.#deps.room().setWorkspace(updated)
      this.#deps.onupdated()?.()
    } catch (error) {
      toast('メンバーを変更できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    } finally {
      this.saving = false
    }
  }

  saveParticipation(
    agentId: string,
    participation: WorkspaceMemberView['participation'],
  ): Promise<void> {
    const id = this.#deps.workspaceId()
    const room = this.#deps.room()
    return room.queueParticipationSave(id, agentId, async () => {
      const shown = room.workspace?.workspaceId === id ? room.workspace : undefined
      const before = shown?.members.find((member) => member.agentId === agentId)?.participation
      if (shown !== undefined) {
        if (before === undefined || before === participation) return
        room.setWorkspace({
          ...shown,
          members: shown.members.map((member) =>
            member.agentId === agentId ? { ...member, participation } : member,
          ),
        })
      }
      try {
        await setWorkspaceMemberParticipation({
          workspaceId: id,
          requestId: crypto.randomUUID(),
          agentId,
          participation,
        })
        this.#deps.onupdated()?.()
      } catch (error) {
        const current = room.workspace
        if (before !== undefined && current?.workspaceId === id) {
          room.setWorkspace({
            ...current,
            members: current.members.map((member) =>
              member.agentId === agentId && member.participation === participation
                ? { ...member, participation: before }
                : member,
            ),
          })
        }
        toast('参加スタイルを変更できませんでした', {
          description: formatFailureReason(error),
          variant: 'destructive',
        })
      }
    })
  }

  removeMember(agentId: string): void {
    const workspace = this.#deps.workspace()
    if (workspace === undefined) return
    const next = workspace.members.map((member) => member.agentId).filter((id) => id !== agentId)
    if (next.length === 0) return
    void this.saveMembers(next)
  }

  async addMember(agentId: string): Promise<void> {
    const id = this.#deps.workspaceId()
    const currentWorkspace = this.#deps.workspace()
    if (currentWorkspace === undefined) return
    const room = this.#deps.room()
    const membershipEpoch = room.membershipEpoch
    const beforeReplace = singleMemberReplacementNeeded(
      currentWorkspace.members,
      this.#deps.agents(),
    )
    let latestAgents: readonly AgentSummary[]
    try {
      const refresh = this.#deps.refreshAgents()
      latestAgents = refresh === undefined ? this.#deps.agents() : await refresh()
    } catch {
      toast('メンバーを変更できませんでした', {
        description: 'メンバーの状態を確認できませんでした。時間をおいてもう一度お試しください。',
        variant: 'destructive',
      })
      return
    }
    const workspace = this.#deps.workspace()
    if (
      this.#deps.isDisposed() ||
      room.workspaceId !== id ||
      workspace === undefined ||
      this.#deps.archived()
    ) {
      return
    }
    const afterReplace = singleMemberReplacementNeeded(workspace.members, latestAgents)
    if (room.membershipEpoch !== membershipEpoch || afterReplace !== beforeReplace) {
      toast('メンバーを変更できませんでした', {
        description: 'メンバーの状態が変わりました。内容を確認してからもう一度お試しください。',
        variant: 'destructive',
      })
      return
    }
    if (afterReplace) {
      await this.saveMembers([agentId])
      return
    }
    await this.saveMembers([...workspace.members.map((member) => member.agentId), agentId])
  }
}
