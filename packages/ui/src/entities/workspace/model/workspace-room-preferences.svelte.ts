import type { PendingSend } from './member-selection.js'
import type { WorkspaceMessageView } from '@kodama/agents/protocol'

export function createWorkspaceRoomPreferences() {
  let drafts = $state<Record<string, string>>({})
  const participationSaves = new Map<string, Map<string, Promise<void>>>()
  let mentionMap = $state<Record<string, string[]>>({})
  let chosenMap = $state<Record<string, string[]>>({})
  let replyTargets = $state<Record<string, WorkspaceMessageView | undefined>>({})
  let pendingSends = $state<Record<string, PendingSend | undefined>>({})

  function chooseMentions(id: string, agentIds: string[]): void {
    mentionMap = { ...mentionMap, [id]: agentIds }
    chosenMap = { ...chosenMap, [id]: agentIds }
  }

  return {
    participationSaves(id: string): Promise<void>[] {
      return [...(participationSaves.get(id)?.values() ?? [])]
    },
    queueParticipationSave(id: string, agentId: string, save: () => Promise<void>): Promise<void> {
      const saves = participationSaves.get(id) ?? new Map<string, Promise<void>>()
      participationSaves.set(id, saves)
      const task = (saves.get(agentId) ?? Promise.resolve()).catch(() => undefined).then(save)
      saves.set(agentId, task)
      const settle = () => {
        if (saves.get(agentId) === task) saves.delete(agentId)
        if (saves.size === 0 && participationSaves.get(id) === saves) participationSaves.delete(id)
      }
      void task.then(settle, settle)
      return task
    },
    draft(id: string | undefined): string {
      return id === undefined ? '' : (drafts[id] ?? '')
    },
    setDraft(id: string, value: string): void {
      drafts = { ...drafts, [id]: value }
      if (value === '') chosenMap = { ...chosenMap, [id]: mentionMap[id] ?? [] }
    },
    mentions(id: string | undefined): string[] {
      return id === undefined ? [] : (mentionMap[id] ?? [])
    },
    setMentions(id: string, agentIds: string[]): void {
      chooseMentions(id, agentIds)
    },
    toggleMention(id: string, agentId: string): void {
      const current = mentionMap[id] ?? []
      chooseMentions(
        id,
        current.includes(agentId)
          ? current.filter((item) => item !== agentId)
          : [...current, agentId],
      )
    },
    pruneMentions(
      id: string,
      members: readonly { agentId: string; status: string }[],
      activeAgentIds: Set<string> | undefined,
    ): void {
      const selected = mentionMap[id]
      if (selected === undefined) return
      const valid = new Set(
        members
          .filter((member) =>
            activeAgentIds === undefined
              ? member.status === 'active'
              : activeAgentIds.has(member.agentId),
          )
          .map((member) => member.agentId),
      )
      const next = selected.filter((agentId) => valid.has(agentId))
      if (next.length !== selected.length) mentionMap = { ...mentionMap, [id]: next }
    },
    lostRecipients(id: string | undefined): string[] {
      if (id === undefined || (mentionMap[id]?.length ?? 0) > 0) return []
      return chosenMap[id] ?? []
    },
    chosenRecipients(id: string | undefined): string[] {
      return id === undefined ? [] : (chosenMap[id] ?? [])
    },
    replyTarget(id: string | undefined): WorkspaceMessageView | undefined {
      return id === undefined ? undefined : replyTargets[id]
    },
    setReplyTarget(id: string, message: WorkspaceMessageView | undefined): void {
      replyTargets = { ...replyTargets, [id]: message }
    },
    pendingSend(id: string | undefined) {
      return id === undefined ? undefined : pendingSends[id]
    },
    setPendingSend(id: string, value: PendingSend): void {
      pendingSends = { ...pendingSends, [id]: value }
    },
    clearPendingSend(id: string, requestId: string): void {
      if (pendingSends[id]?.requestId !== requestId) return
      pendingSends = { ...pendingSends, [id]: undefined }
    },
  }
}
