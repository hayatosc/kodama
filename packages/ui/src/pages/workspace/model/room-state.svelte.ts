import { createDrafts } from './drafts.svelte.js'
import type { DraftFile } from '#features/compose-message/index.js'
import type { PendingSend } from './member-selection.js'
import type {
  WorkspaceHistoryPage,
  WorkspaceMessageView,
  WorkspaceStreamEvent,
  WorkspaceSummary,
  WorkspaceTurnView,
  WorkspaceView,
} from '@kodama/agents/protocol'

type OutgoingSend = Pick<PendingSend, 'content' | 'mentions' | 'everyone'> & {
  typed: string
  files: readonly DraftFile[]
  upload?: { sent: number; cancel: () => void } | undefined
}

function oldestContiguousSeq(messages: readonly WorkspaceMessageView[]): number | undefined {
  let boundary = messages.at(-1)?.seq
  if (boundary === undefined) return undefined
  for (let index = messages.length - 2; index >= 0; index--) {
    const message = messages[index]
    if (message === undefined || message.seq !== boundary - 1) break
    boundary = message.seq
  }
  return boundary
}

function upsertMessage(
  messages: WorkspaceMessageView[],
  message: WorkspaceMessageView,
): WorkspaceMessageView[] {
  const index = messages.findIndex((item) => item.messageId === message.messageId)
  if (index < 0) return [...messages, message].toSorted((a, b) => a.seq - b.seq)
  const next = [...messages]
  next[index] = message
  return next
}

const TURN_STATE_RANK = {
  pending: 0,
  running: 1,
  completed: 2,
  failed: 2,
  cancelled: 2,
} as const

function upsertTurn(turns: WorkspaceTurnView[], turn: WorkspaceTurnView): WorkspaceTurnView[] {
  const index = turns.findIndex((item) => item.turnId === turn.turnId)
  if (index < 0) return [...turns, turn]
  const next = [...turns]
  const previous = next[index]
  if (previous !== undefined && TURN_STATE_RANK[turn.state] < TURN_STATE_RANK[previous.state]) {
    return turns
  }
  if (
    previous !== undefined &&
    TURN_STATE_RANK[previous.state] === TURN_STATE_RANK.failed &&
    turn.state !== previous.state
  ) {
    return turns
  }
  if (
    turn.state === 'running' &&
    previous?.state === 'running' &&
    (previous.partialText?.length ?? 0) > (turn.partialText?.length ?? 0)
  ) {
    next[index] = { ...turn, partialText: previous.partialText }
    return next
  }
  next[index] =
    turn.state === 'running' && turn.partialText === undefined && previous !== undefined
      ? { ...turn, partialText: previous.partialText }
      : turn
  return next
}

export type WorkspaceRemote = {
  markWorkspaceRead: (input: { workspaceId: string; lastReadSeq: number }) => Promise<unknown>
  workspaceHistory: (input: { workspaceId: string; before?: number; limit?: number }) => {
    refresh: () => Promise<unknown>
    current: WorkspaceHistoryPage | undefined
  }
}

export function createWorkspaceRoomState(
  loadRemote: () => Promise<WorkspaceRemote> = () => import('../api/workspace.remote.js'),
) {
  let workspaceId = $state<string>()
  let workspace = $state<WorkspaceView>()
  let messages = $state<WorkspaceMessageView[]>([])
  let turns = $state<WorkspaceTurnView[]>([])
  let routingMessageIds = $state<string[]>([])
  let closedRouteMessageIds = $state<string[]>([])
  let snapshotEpoch = $state(0)
  let workEpoch = $state(0)
  let filesEpoch = $state(0)
  let workFileAllEpoch = $state(0)
  let workFileEpochs = $state<Record<string, number>>({})
  let readPosition = $state(0)
  let loaded = $state(false)
  let loadingOlder = $state(false)
  let olderLoadFailed = $state(false)
  let exhaustedBefore = $state<number>()
  let membershipEpoch = $state(0)
  let confirmedReadPosition = 0
  let historyGeneration = 0
  let selectionGeneration = 0
  let activeAgentIds: Set<string> | undefined
  let blockedReadSeq = 0
  const drafts = createDrafts('kodama.workspace.drafts')
  // Kept here because the room view is recreated whenever another room is opened.
  const participationSaves = new Map<string, Map<string, Promise<void>>>()
  let turnTools = $state<Record<string, string | undefined>>({})
  let mentionMap = $state<Record<string, string[]>>({})
  // What the operator last chose; members that became unavailable are removed from mentionMap only.
  let chosenMap = $state<Record<string, string[]>>({})
  let replyTargets = $state<Record<string, WorkspaceMessageView | undefined>>({})
  let sendProblems = $state<Record<string, string | undefined>>({})
  let pendingSends = $state<Record<string, PendingSend | undefined>>({})
  let draftFiles = $state.raw<Record<string, readonly DraftFile[]>>({})
  let outgoingSends = $state<Record<string, OutgoingSend | undefined>>({})

  function select(id: string | undefined): void {
    if (id === workspaceId) return
    workspaceId = id
    workspace = undefined
    messages = []
    turns = []
    routingMessageIds = []
    closedRouteMessageIds = []
    snapshotEpoch = 0
    workEpoch = 0
    filesEpoch = 0
    workFileAllEpoch = 0
    workFileEpochs = {}
    readPosition = 0
    loaded = false
    membershipEpoch = 0
    confirmedReadPosition = 0
    blockedReadSeq = 0
    selectionGeneration += 1
    historyGeneration += 1
    loadingOlder = false
    olderLoadFailed = false
    exhaustedBefore = undefined
  }

  function membershipSignature(members: readonly { agentId: string }[] | undefined): string {
    return (members ?? []).map((member) => member.agentId).join('\u0000')
  }

  function pruneMentions(members: readonly { agentId: string; status: string }[]): void {
    if (workspaceId === undefined) return
    const selected = mentionMap[workspaceId]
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
    if (next.length !== selected.length) {
      mentionMap = { ...mentionMap, [workspaceId]: next }
    }
  }

  function chooseMentions(id: string, agentIds: string[]): void {
    mentionMap = { ...mentionMap, [id]: agentIds }
    chosenMap = { ...chosenMap, [id]: agentIds }
  }

  function setAgentRegistry(agentIds: readonly string[]): void {
    activeAgentIds = new Set(agentIds)
    if (workspace !== undefined) pruneMentions(workspace.members)
  }

  function syncMembership(next: { members: readonly { agentId: string; status: string }[] }): void {
    if (workspace === undefined) return
    if (membershipSignature(workspace.members) !== membershipSignature(next.members)) {
      membershipEpoch += 1
    }
  }

  function setWorkspace(view: WorkspaceView): void {
    if (view.workspaceId !== workspaceId) return
    if (workspace !== undefined && view.revision < workspace.revision) return
    syncMembership(view)
    workspace = view
    pruneMentions(view.members)
    if (!loaded) loaded = true
  }

  function applySummary(summary: WorkspaceSummary & { instructions?: string }): void {
    if (workspace === undefined || summary.workspaceId !== workspace.workspaceId) return
    if (summary.revision < workspace.revision) return
    syncMembership(summary)
    workspace = { ...workspace, ...summary }
    pruneMentions(summary.members)
  }

  function applyEvent(event: WorkspaceStreamEvent): void {
    if (event.type === 'list' || event.type === 'summary') {
      if (event.type === 'summary') applySummary(event.workspace)
      return
    }
    if (event.workspaceId !== workspaceId) return
    if (event.type === 'work' || event.type === 'schedule' || event.type === 'snapshot')
      workEpoch += 1
    if (event.type === 'files' || event.type === 'snapshot') filesEpoch += 1
    if (event.type === 'snapshot') {
      workFileAllEpoch += 1
    } else if (event.type === 'files') {
      if (event.sourceWorkIds === undefined) {
        workFileAllEpoch += 1
      } else {
        for (const workId of event.sourceWorkIds) {
          workFileEpochs[workId] = (workFileEpochs[workId] ?? 0) + 1
        }
      }
    }
    if (event.type === 'snapshot') {
      blockedReadSeq = 0
      const snapshotMessages = event.messages
      const snapshotMin = snapshotMessages[0]?.seq
      const merged = [...messages, ...snapshotMessages]
      const byId = new Map(merged.map((message) => [message.messageId, message]))
      let nextMessages = [...byId.values()].toSorted((a, b) => a.seq - b.seq)
      const hasGap = nextMessages.some((message, index) => {
        const previous = nextMessages[index - 1]
        return index > 0 && previous !== undefined && previous.seq + 1 !== message.seq
      })
      if (hasGap && snapshotMin !== undefined) {
        nextMessages = nextMessages.filter((message) => message.seq >= snapshotMin)
      }
      const messageIds = new Set(nextMessages.map((message) => message.messageId))
      const snapshotMessageIds = new Set(snapshotMessages.map((message) => message.messageId))
      const snapshotTurnIds = new Set(event.turns.map((turn) => turn.turnId))
      const retained = turns.filter(
        (turn) =>
          messageIds.has(turn.messageId) &&
          !snapshotMessageIds.has(turn.messageId) &&
          !snapshotTurnIds.has(turn.turnId) &&
          (turn.state === 'completed' || turn.state === 'failed' || turn.state === 'cancelled') &&
          !nextMessages.some(
            (message) =>
              message.actor.kind === 'agent' &&
              message.actor.agentId === turn.agentId &&
              message.replyToMessageId === turn.messageId,
          ),
      )
      if (workspace === undefined || event.workspace.revision >= workspace.revision) {
        syncMembership(event.workspace)
        workspace = event.workspace
        pruneMentions(event.workspace.members)
      }
      messages = nextMessages
      turns = [...retained, ...event.turns.filter((turn) => messageIds.has(turn.messageId))]
      const previousRouting = routingMessageIds
      routingMessageIds = event.routingMessageIds ?? []
      closedRouteMessageIds = [
        ...new Set([
          ...closedRouteMessageIds.filter((messageId) => !routingMessageIds.includes(messageId)),
          ...previousRouting.filter((messageId) => !routingMessageIds.includes(messageId)),
        ]),
      ]
      snapshotEpoch += 1
      readPosition = event.readPosition
      confirmedReadPosition = event.readPosition
      loaded = true
      return
    }
    if (event.type === 'message') {
      messages = upsertMessage(messages, event.message)
      if (workspace !== undefined && event.message.seq > workspace.lastMessageSeq) {
        const lastMessageSeq = event.message.seq
        workspace = {
          ...workspace,
          lastMessageSeq,
          unreadCount: Math.max(0, lastMessageSeq - readPosition),
        }
      }
      return
    }
    if (event.type === 'turn') {
      delete turnTools[event.turn.turnId]
      turns = upsertTurn(turns, event.turn)
      return
    }
    if (event.type === 'route') {
      if (event.active) {
        if (!closedRouteMessageIds.includes(event.messageId)) {
          routingMessageIds = [...new Set([...routingMessageIds, event.messageId])]
        }
      } else {
        routingMessageIds = routingMessageIds.filter((messageId) => messageId !== event.messageId)
        closedRouteMessageIds = [...new Set([...closedRouteMessageIds, event.messageId])]
      }
      return
    }
    if (event.type === 'turn_delta') {
      delete turnTools[event.turnId]
      turns = turns.map((turn) =>
        turn.turnId === event.turnId && turn.state === 'running'
          ? { ...turn, partialText: `${turn.partialText ?? ''}${event.delta}` }
          : turn,
      )
      return
    }
    if (event.type === 'turn_reset') {
      turnTools[event.turnId] = event.tool
      turns = turns.map((turn) =>
        turn.turnId === event.turnId ? { ...turn, partialText: undefined } : turn,
      )
      return
    }
    if (event.type === 'read') {
      readPosition = event.readPosition
      confirmedReadPosition = event.readPosition
      if (workspace !== undefined) {
        workspace = {
          ...workspace,
          unreadCount: Math.max(0, workspace.lastMessageSeq - event.readPosition),
        }
      }
    }
  }

  async function loadOlder(): Promise<void> {
    const id = workspaceId
    if (id === undefined || loadingOlder || messages.length === 0) return
    const before = oldestContiguousSeq(messages)
    if (before === undefined || before <= 1 || before === exhaustedBefore) return
    const selection = selectionGeneration
    const generation = ++historyGeneration
    const historySnapshotEpoch = snapshotEpoch
    loadingOlder = true
    olderLoadFailed = false
    try {
      const { workspaceHistory } = await loadRemote()
      const query = workspaceHistory({ workspaceId: id, before, limit: 50 })
      await query.refresh()
      const page = query.current
      if (
        workspaceId !== id ||
        selectionGeneration !== selection ||
        historyGeneration !== generation
      )
        return
      if (page === undefined) {
        olderLoadFailed = true
        return
      }
      const merged = [...page.messages, ...messages]
      const seen = new Set<string>()
      messages = merged
        .filter((message) => {
          if (seen.has(message.messageId)) return false
          seen.add(message.messageId)
          return true
        })
        .toSorted((a, b) => a.seq - b.seq)
      if (page.messages.length === 0) exhaustedBefore = before
      else if (oldestContiguousSeq(messages) === before) olderLoadFailed = true
      const snapshotChanged = snapshotEpoch !== historySnapshotEpoch
      const historyTurns = snapshotChanged
        ? page.turns.filter((turn) => turn.state !== 'pending' && turn.state !== 'running')
        : page.turns
      turns = historyTurns.reduce((current, turn) => upsertTurn(current, turn), turns)
      if (!snapshotChanged && page.routingMessageIds !== undefined) {
        routingMessageIds = [
          ...new Set([
            ...routingMessageIds,
            ...page.routingMessageIds.filter(
              (messageId) => !closedRouteMessageIds.includes(messageId),
            ),
          ]),
        ]
      }
    } catch (error) {
      if (selectionGeneration !== selection || historyGeneration !== generation) return
      olderLoadFailed = true
      throw error
    } finally {
      if (selectionGeneration === selection && historyGeneration === generation) {
        loadingOlder = false
      }
    }
  }

  async function markRead(lastSeq: number): Promise<void> {
    const id = workspaceId
    const generation = selectionGeneration
    const readSnapshotEpoch = snapshotEpoch
    if (id === undefined || lastSeq <= readPosition || lastSeq <= blockedReadSeq) return
    readPosition = lastSeq
    if (workspace !== undefined) {
      workspace = { ...workspace, unreadCount: Math.max(0, workspace.lastMessageSeq - lastSeq) }
    }
    try {
      const { markWorkspaceRead } = await loadRemote()
      await markWorkspaceRead({ workspaceId: id, lastReadSeq: lastSeq })
      if (workspaceId === id && selectionGeneration === generation) {
        confirmedReadPosition = Math.max(confirmedReadPosition, lastSeq)
      }
    } catch {
      if (workspaceId !== id || selectionGeneration !== generation) return
      if (snapshotEpoch !== readSnapshotEpoch) return
      blockedReadSeq = Math.max(blockedReadSeq, lastSeq)
      if (readPosition !== lastSeq) return
      readPosition = confirmedReadPosition
      if (workspace !== undefined) {
        workspace = {
          ...workspace,
          unreadCount: Math.max(0, workspace.lastMessageSeq - confirmedReadPosition),
        }
      }
    }
  }

  function retryBlockedRead(): void {
    if (blockedReadSeq > 0) blockedReadSeq = 0
  }

  return {
    get workEpoch() {
      return workEpoch
    },
    get filesEpoch() {
      return filesEpoch
    },
    workFileEpoch(workId: string) {
      return `${workFileAllEpoch}:${workFileEpochs[workId] ?? 0}`
    },
    select,
    retryBlockedRead,
    setAgentRegistry,
    setWorkspace,
    applyEvent,
    markRead,
    loadOlder,
    loadDrafts: () => drafts.load(),
    get workspaceId() {
      return workspaceId
    },
    get workspace() {
      return workspace
    },
    get messages() {
      return messages
    },
    get turns() {
      return turns
    },
    get routingMessageIds() {
      return routingMessageIds
    },
    get snapshotEpoch() {
      return snapshotEpoch
    },
    get readPosition() {
      return readPosition
    },
    get loaded() {
      return loaded
    },
    get loadingOlder() {
      return loadingOlder
    },
    get olderLoadFailed() {
      return olderLoadFailed
    },
    get hasOlder() {
      const before = oldestContiguousSeq(messages)
      return before !== undefined && before > 1 && before !== exhaustedBefore
    },
    get membershipEpoch() {
      return membershipEpoch
    },
    toolInUse(turnId: string): string | undefined {
      return turnTools[turnId]
    },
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
      return id === undefined ? '' : drafts.of(id)
    },
    setDraft(id: string, value: string): void {
      drafts.set(id, value)
      if (value === '') chosenMap = { ...chosenMap, [id]: mentionMap[id] ?? [] }
    },
    files(id: string): readonly DraftFile[] {
      return draftFiles[id] ?? []
    },
    setFiles(id: string, files: readonly DraftFile[]): void {
      draftFiles = { ...draftFiles, [id]: files }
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
    /** Chosen recipients that became unavailable; the operator has to choose again. */
    lostRecipients(id: string | undefined): string[] {
      if (id === undefined || (mentionMap[id]?.length ?? 0) > 0) return []
      return chosenMap[id] ?? []
    },
    /** Recipients as the operator chose them, including any that became unavailable since. */
    chosenRecipients(id: string | undefined): string[] {
      return id === undefined ? [] : (chosenMap[id] ?? [])
    },
    replyTarget(id: string | undefined): WorkspaceMessageView | undefined {
      return id === undefined ? undefined : replyTargets[id]
    },
    setReplyTarget(id: string, message: WorkspaceMessageView | undefined): void {
      replyTargets = { ...replyTargets, [id]: message }
    },
    outgoing(id: string): OutgoingSend | undefined {
      return outgoingSends[id]
    },
    sendProblem(id: string): string | undefined {
      return sendProblems[id]
    },
    setSendProblem(id: string, reason: string): void {
      sendProblems = { ...sendProblems, [id]: reason }
    },
    startSending(id: string, message: Omit<OutgoingSend, 'typed'>): void {
      sendProblems = { ...sendProblems, [id]: undefined }
      outgoingSends = { ...outgoingSends, [id]: { ...message, typed: '' } }
    },
    typeWhileSending(id: string, typed: string): void {
      const sending = outgoingSends[id]
      if (sending) outgoingSends = { ...outgoingSends, [id]: { ...sending, typed } }
    },
    setUpload(id: string, upload: OutgoingSend['upload']): void {
      const sending = outgoingSends[id]
      if (sending) outgoingSends = { ...outgoingSends, [id]: { ...sending, upload } }
    },
    finishSending(id: string): void {
      const typed = outgoingSends[id]?.typed ?? ''
      outgoingSends = { ...outgoingSends, [id]: undefined }
      if (typed !== '') drafts.set(id, [drafts.of(id), typed].filter(Boolean).join('\n'))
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
