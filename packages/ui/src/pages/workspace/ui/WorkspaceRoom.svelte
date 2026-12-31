<script lang="ts">
  import { goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import ArrowDown from '@lucide/svelte/icons/arrow-down'
  import ArrowUp from '@lucide/svelte/icons/arrow-up'
  import AtSign from '@lucide/svelte/icons/at-sign'
  import Check from '@lucide/svelte/icons/check'
  import ChevronLeft from '@lucide/svelte/icons/chevron-left'
  import ClipboardPlus from '@lucide/svelte/icons/clipboard-plus'
  import Forward from '@lucide/svelte/icons/forward'
  import Info from '@lucide/svelte/icons/info'
  import Paperclip from '@lucide/svelte/icons/paperclip'
  import Reply from '@lucide/svelte/icons/reply'
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw'
  import Square from '@lucide/svelte/icons/square'
  import UsersRound from '@lucide/svelte/icons/users-round'
  import X from '@lucide/svelte/icons/x'
  import { isHttpError } from '@sveltejs/kit'
  import { tick } from 'svelte'
  import { on } from 'svelte/events'
  import { MediaQuery, SvelteMap, SvelteURLSearchParams } from 'svelte/reactivity'
  import * as v from 'valibot'
  import { AgentAvatar, agentIdentity } from '#entities/agent/index.js'
  import { loadStreamdown, Message, UserText } from '#entities/message/index.js'
  import {
    AttachmentChips,
    attachmentError,
    checkPhotos,
    createFileDrop,
    pasteFiles,
    withoutFiles,
    type DraftFile,
  } from '#features/compose-message/index.js'
  import { answerWithin } from '#shared/api/answer-within.js'
  import {
    formatFailureCause,
    formatFailureReason,
    isModelFailure,
    reasonOf,
  } from '#shared/api/failure.js'
  import { createRepeatable } from '#shared/api/request-ids.js'
  import {
    MESSAGE_CONTENT_MAX_LENGTH,
    MessageContent,
    WORKSPACE_INSTRUCTIONS_MAX_LENGTH,
  } from '#shared/config/message-limit.js'
  import { announce } from '#shared/lib/announce.js'
  import { useMount, watch } from '#shared/lib/effects/index.js'
  import { createFollowLatest } from '#shared/lib/follow-latest.svelte.js'
  import { held } from '#shared/lib/held.svelte.js'
  import { formatToolActivity } from '#shared/lib/mcp.js'
  import { preview } from '#shared/lib/preview.js'
  import { isSendKey } from '#shared/lib/send-key.js'
  import { toastFailure } from '#shared/lib/toast-failure.js'
  import { cn } from '#shared/lib/utils.js'
  import { lengthIssue } from '#shared/lib/validation.js'
  import { Button, CopyButton } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import * as Drawer from '#shared/ui/drawer/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as Popover from '#shared/ui/popover/index.js'
  import * as Tabs from '#shared/ui/tabs/index.js'
  import { Textarea } from '#shared/ui/textarea/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import {
    archiveWorkspace,
    changeWorkspaceMembers,
    restoreWorkspace,
    retryWorkspaceTurn,
    sendWorkspaceMessage,
    setWorkspaceMemberParticipation,
    stopWorkspace,
    updateWorkspace,
    workspaceFiles,
    workspaceFile,
    workspaceWorks,
  } from '../api/workspace.remote.js'
  import { hasRequestText, requestBehind } from '../model/direct-request.js'
  import {
    memberActive,
    recipientProblem,
    repeatsPendingSend,
    singleMemberReplacementNeeded,
    type PendingSend,
  } from '../model/member-selection.js'
  import { roomFilesAsDrafts, shareRoomFiles, sharedFileIds } from '../model/room-files.js'
  import { replyAnnouncement } from '../model/transcript.js'
  import { fileRequestSource } from '../model/work-request.js'
  import { awaitsOperator } from '../model/work-view.js'
  import ConversationLoading from './ConversationLoading.svelte'
  import CredentialsLink from './CredentialsLink.svelte'
  import DisconnectedCallout from './DisconnectedCallout.svelte'
  import FilePanel from './FilePanel.svelte'
  import SendingNote from './SendingNote.svelte'
  import WorkDecision from './WorkDecision.svelte'
  import WorkFileLinks from './WorkFileLinks.svelte'
  import WorkPanel from './WorkPanel.svelte'
  import WorkspaceFilePreview from './WorkspaceFilePreview.svelte'
  import WorkspaceMembers from './WorkspaceMembers.svelte'
  import WorkspaceMemories from './WorkspaceMemories.svelte'
  import WorkStatusLabel from './WorkStatusLabel.svelte'
  import type { createWorkspaceRoomState } from '../model/room-state.svelte.js'
  import type { WORKSPACE_MENTION_LIMIT as WorkspaceMentionLimit } from '@kodama/agents/protocol'
  import type {
    AgentSummary,
    WorkspaceMemberView,
    WorkspaceFileView,
  } from '@kodama/agents/protocol'
  import type { Snippet } from 'svelte'
  import type { Attachment } from 'svelte/attachments'

  const WORKSPACE_MENTION_LIMIT = 10 satisfies typeof WorkspaceMentionLimit

  let {
    workspaceId,
    name,
    room,
    agents,
    mainAgentId,
    onback,
    onupdated,
    onreload,
    ondirect,
    onchoosemodel,
    onagentchanged,
    disconnected = false,
  }: {
    disconnected?: boolean
    workspaceId: string
    /** Known from the list before the room itself has loaded. */
    name?: string | undefined
    room: ReturnType<typeof createWorkspaceRoomState>
    agents: readonly AgentSummary[]
    mainAgentId?: string
    onback?: () => void
    onupdated?: () => void
    onreload?: () => void
    ondirect?: (agentId: string, request: string, files: readonly DraftFile[]) => void
    onchoosemodel?: (agentId: string) => void
    onagentchanged?: (agentId: string) => Promise<void>
  } = $props()

  const phone = new MediaQuery('(width < 64rem)', false)
  const touch = new MediaQuery('(pointer: coarse)', false)
  const id = $props.id()
  const desktop = new MediaQuery('(width >= 80rem)', false)
  const workRequests = new SvelteMap<string, string>()
  const worksQuery = $derived(workspaceWorks({ workspaceId }))
  let filesBefore = $state<string | undefined>()
  let olderFiles = $state<WorkspaceFileView[]>([])
  const filesQuery = $derived(
    workspaceFiles(
      filesBefore === undefined ? { workspaceId } : { workspaceId, before: filesBefore },
    ),
  )
  const openWorkId = $derived(page.url.searchParams.get('work') || undefined)
  const workDetailOpen = $derived(openWorkId !== undefined)
  const openFileId = $derived(page.url.searchParams.get('file') || undefined)
  const fileDetailOpen = $derived(openFileId !== undefined)
  const narrowViewer = new MediaQuery('(width < 56rem)', false)
  let expandedFile = $state(false)
  const fileOnly = $derived(fileDetailOpen && (narrowViewer.current || expandedFile))
  const retainedFile = held<string | undefined>(() => openFileId, undefined)
  let fileOrigin: HTMLElement | undefined
  const works = $derived(worksQuery.current ?? [])
  const filesPage = $derived(filesQuery.current ?? [])
  const files = $derived(
    filesBefore === undefined
      ? filesPage
      : [
          ...olderFiles,
          ...filesPage.filter((file) => !olderFiles.some((old) => old.fileId === file.fileId)),
        ],
  )
  let startRequest = $state<{ messageId: string; memberId?: string }>()
  let startFiles = $state<string[]>([])
  const selectedFileId = $derived(retainedFile.current)
  const selectedFileQuery = $derived(
    selectedFileId === undefined
      ? undefined
      : workspaceFile({ workspaceId, fileId: selectedFileId }),
  )
  const selectedFile = $derived(
    selectedFileQuery?.error === undefined ? selectedFileQuery?.current : undefined,
  )
  let panel = $state('members')
  let workPanel = $state<HTMLElement | null>(null)
  watch(
    () => openWorkId,
    () => workPanel?.scrollTo({ top: 0 }),
  )
  const waiting = $derived(works.filter((work) => awaitsOperator(work.status)))
  function changePanel(next: string): void {
    panel = next
    if (!fileDetailOpen && workDetailOpen && next !== 'work') {
      void goto(resolve('/(workspace)/workspaces/[workspaceId]', { workspaceId }), { reset: false })
    }
  }
  watch(
    () => ({ epoch: room.workEpoch, workspaceId: room.workspace?.workspaceId }),
    (next) => {
      if (next.workspaceId !== workspaceId) return
      void worksQuery.refresh().catch(() => undefined)
    },
  )
  watch(
    () => ({ epoch: room.filesEpoch, workspaceId: room.workspace?.workspaceId }),
    (next) => {
      if (next.workspaceId !== workspaceId) return
      queueMicrotask(() => {
        filesBefore = undefined
        olderFiles = []
      })
      void filesQuery.refresh().catch(() => undefined)
      void selectedFileQuery?.refresh().catch(() => undefined)
    },
  )
  watch(
    () => ({ workId: openWorkId, wide: desktop.current }),
    ({ workId, wide }) => {
      if (workId !== undefined) {
        queueMicrotask(() => {
          panel = 'work'
          detailsOpen = !wide
        })
      }
    },
  )
  watch(
    () => openFileId,
    (id) => {
      if (id === undefined && fileOrigin) {
        const origin = fileOrigin
        fileOrigin = undefined
        void tick().then(() => {
          if (!disposed && !fileDetailOpen)
            (origin.isConnected ? origin : composerBox)?.focus({ preventScroll: true })
        })
      }
    },
  )
  function openFileFrom(file: Pick<WorkspaceFileView, 'fileId'>): void {
    if (!fileDetailOpen && document.activeElement instanceof HTMLElement)
      fileOrigin = document.activeElement
    expandedFile = false
    detailsOpen = false
    const params = new SvelteURLSearchParams(page.url.search)
    params.set('file', file.fileId)
    void goto(
      resolve(`/(workspace)/workspaces/[workspaceId]?${params.toString()}`, { workspaceId }),
      {
        reset: false,
        replace: fileDetailOpen,
        state: fileDetailOpen ? page.state : { workspaceFileOpened: true },
      },
    )
  }
  function closeFile(): void {
    if (page.state.workspaceFileOpened) {
      history.back()
      return
    }
    const params = new SvelteURLSearchParams(page.url.search)
    params.delete('file')
    void goto(
      params.size === 0
        ? resolve('/(workspace)/workspaces/[workspaceId]', { workspaceId })
        : resolve(`/(workspace)/workspaces/[workspaceId]?${params.toString()}`, { workspaceId }),
      { reset: false, replace: true },
    )
  }
  function setDetailsOpen(next: boolean): void {
    const wasOpen = detailsOpen
    detailsOpen = next
    if (!next && wasOpen && !desktop.current && workDetailOpen && !fileDetailOpen) {
      void goto(resolve('/(workspace)/workspaces/[workspaceId]', { workspaceId }), {
        reset: false,
      })
    }
  }
  function openWorkDetail(workId: string): void {
    if (!desktop.current) detailsOpen = true
    void goto(
      resolve(`/(workspace)/workspaces/[workspaceId]?work=${encodeURIComponent(workId)}`, {
        workspaceId,
      }),
      { reset: false },
    )
  }
  function quoted(message: (typeof messages)[number]): string {
    return (
      preview(message.content, 48) ||
      (message.files ?? []).map(({ filename }) => filename).join('、')
    )
  }
  let handingOver = $state(false)
  async function handOver(
    agentId: string,
    request: NonNullable<ReturnType<typeof requestBehind>>,
  ): Promise<void> {
    handingOver = true
    let files: DraftFile[] = []
    try {
      files = await roomFilesAsDrafts(workspaceId, request.files ?? [])
    } catch (error) {
      toast('添付ファイルを引き継げませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
      if (!hasRequestText(request)) return
    } finally {
      handingOver = false
    }
    if (!disposed) ondirect?.(agentId, request.content, files)
  }
  function requestWorkFrom(messageId: string, memberId?: string): void {
    startFiles = messageById(messageId)?.files?.map((file) => file.fileId) ?? []
    changePanel('work')
    startRequest = { messageId, ...(memberId !== undefined && { memberId }) }
    if (!desktop.current) detailsOpen = true
  }
  function loadMoreFiles(): void {
    const last = filesPage.at(-1)
    if (last === undefined) return
    olderFiles = [
      ...olderFiles,
      ...filesPage.filter((file) => !olderFiles.some((old) => old.fileId === file.fileId)),
    ]
    filesBefore = last.fileId
  }
  function requestWorkForFile(file: WorkspaceFileView): void {
    startFiles = [file.fileId]
    startRequest = { messageId: fileRequestSource(file, room.messages) }
  }
  const targetMessageId = $derived(page.url.searchParams.get('message') || undefined)
  let linkShown = $derived(workspaceId !== undefined && targetMessageId === undefined)
  let markedMessageId = $derived(targetMessageId)
  let linkGeneration = 0

  function scrollToMessage(messageId: string): HTMLElement | undefined {
    const element = latest.scroller?.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(messageId)}"]`,
    )
    if (!element) return undefined
    element.scrollIntoView({ block: 'center' })
    latest.settle()
    return element
  }

  function showReplied(messageId: string): void {
    markedMessageId = messageId
    scrollToMessage(messageId)?.focus({ preventScroll: true })
  }

  async function showLinked(target: string, generation: number): Promise<void> {
    await tick()
    if (generation !== linkGeneration || targetMessageId !== target || disposed) return
    if (scrollToMessage(target)) linkShown = true
  }
  const workspace = $derived.by(() => {
    const { workspace: stored } = room
    if (stored === undefined) return undefined
    const members = stored.members.map((member) => {
      const status = agents.find((agent) => agent.agentId === member.agentId)?.status
      return status === undefined || status === member.status ? member : { ...member, status }
    })
    return { ...stored, members }
  })
  const messages = $derived(room.messages)
  const highlightedMessageId = $derived(
    targetMessageId !== undefined &&
      messages.some((message) => message.messageId === targetMessageId)
      ? targetMessageId
      : undefined,
  )
  const linkPending = $derived(
    !linkShown && (!room.loaded || highlightedMessageId !== undefined || room.hasOlder),
  )
  const turns = $derived(room.turns)
  const activeMembers = $derived(
    workspace?.members.filter((member) =>
      memberActive(member.agentId, agents, workspace.members),
    ) ?? [],
  )
  const memberMap = $derived(
    new SvelteMap((workspace?.members ?? []).map((member) => [member.agentId, member])),
  )
  const activeTurns = $derived(
    turns.filter((turn) => turn.state === 'pending' || turn.state === 'running'),
  )
  const archived = $derived(workspace?.status === 'archived')
  let memoryOpen = $state(false)

  watch(
    () => archived,
    (value) => {
      if (value) queueMicrotask(() => (memoryOpen = false))
    },
  )

  const draft = $derived(room.draft(workspaceId))
  const outgoing = $derived(room.outgoing(workspaceId))
  const sending = $derived(outgoing !== undefined)
  const draftFiles = $derived(sending ? [] : room.files(workspaceId))
  const sendProblem = $derived(
    draft.trim() || draftFiles.length > 0 ? room.sendProblem(workspaceId) : undefined,
  )
  let filePicker = $state<HTMLInputElement>()
  let fileError = $state<string>()
  const drop = createFileDrop(() => !archived && !sending, addFiles)

  function addFiles(files: FileList): void {
    const next = [
      ...room.files(workspaceId),
      ...Array.from(files, (file) => ({ file, filename: file.name, size: file.size })),
    ]
    fileError = attachmentError(next)
    if (fileError === undefined) {
      const id = workspaceId
      room.setFiles(id, next)
      void checkPhotos(Array.from(files), (refused, reason) => {
        room.setFiles(id, withoutFiles(room.files(id), refused))
        if (id === workspaceId) fileError = reason
      })
    }
    composerBox?.focus({ preventScroll: true })
  }
  function removeFile(file: DraftFile): void {
    room.setFiles(
      workspaceId,
      room.files(workspaceId).filter((item) => item !== file),
    )
    fileError = undefined
    composerBox?.focus({ preventScroll: true })
  }
  let disposed = false
  let picker = $state<'select' | 'send'>()
  let everyoneEpoch = $state<number | null>(null)
  const everyone = $derived(everyoneEpoch === room.membershipEpoch && activeMembers.length > 1)
  let detailsOpen = $state(false)
  let editOpen = $state(false)
  let editBase = $state.raw({ name: '', instructions: '' })
  let editName = $state('')
  let editInstructions = $state('')
  const editIssue = $derived(lengthIssue(editInstructions, WORKSPACE_INSTRUCTIONS_MAX_LENGTH))
  let saving = $state(false)
  let announcedSeq: number | undefined

  watch(
    () => (room.loaded ? messages : undefined),
    (current) => {
      if (current === undefined) return
      const seen = announcedSeq
      announcedSeq = Math.max(seen ?? 0, current.at(-1)?.seq ?? 0)
      if (seen === undefined) return
      for (const { seq, actor, content } of current)
        if (seq > seen && actor.kind === 'agent')
          announce(`${actor.displayName}の${replyAnnouncement(content)}`)
    },
  )
  let composerBox: HTMLTextAreaElement | null = $state(null)
  const latest = createFollowLatest()
  const following = $derived(latest.following && !linkPending)
  let Streamdown = $state.raw<Awaited<ReturnType<typeof loadStreamdown>> | 'failed'>()
  let loadingFormatting = false
  const hasAgentProse = $derived(
    messages.some((message) => message.actor.kind === 'agent') ||
      works.length > 0 ||
      turns.some((turn) => (turn.partialText?.length ?? 0) > 0),
  )
  async function loadFormatting(): Promise<void> {
    if (loadingFormatting || Streamdown !== undefined) return
    loadingFormatting = true
    try {
      Streamdown = await loadStreamdown()
    } catch {
      Streamdown = 'failed'
    } finally {
      loadingFormatting = false
    }
  }
  watch(
    () => hasAgentProse,
    (needed) => {
      if (needed) void loadFormatting()
    },
  )
  let documentVisible = $state(
    typeof document !== 'undefined' && document.visibilityState === 'visible',
  )
  const pageVisible = $derived(documentVisible && !fileOnly)

  useMount(() => {
    const update = () => {
      documentVisible = document.visibilityState === 'visible'
    }
    const stop = on(document, 'visibilitychange', update)
    return () => {
      disposed = true
      stop()
    }
  })

  async function loadOlder(): Promise<void> {
    try {
      await latest.keepPosition('[data-message-id]', room.loadOlder)
    } catch (error) {
      toast('以前のメッセージを読み込めませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    }
  }

  watch(
    () =>
      targetMessageId === undefined
        ? undefined
        : {
            target: targetMessageId,
            ready: room.loaded && room.workspace?.workspaceId === workspaceId,
            found: highlightedMessageId !== undefined,
            loading: room.loadingOlder,
            failed: room.olderLoadFailed,
            hasOlder: room.hasOlder,
          },
    (link) => {
      if (!link || !link.ready) linkGeneration += 1
      else if (linkShown || link.loading) return
      else if (link.found) void showLinked(link.target, ++linkGeneration)
      else if (link.hasOlder && !link.failed) void loadOlder()
    },
  )

  function jumpToLatest(): void {
    linkGeneration += 1
    linkShown = true
    latest.resume()
  }

  watch(
    () =>
      `${room.loaded}:${workspace?.lastMessageSeq ?? 0}:${room.readPosition}:${following}:${pageVisible}`,
    () => {
      if (!room.loaded || workspace === undefined || !following || !pageVisible) return
      if (workspace.lastMessageSeq > room.readPosition) void room.markRead(workspace.lastMessageSeq)
    },
  )

  watch(
    () => pageVisible,
    (visible) => {
      if (!visible || !room.loaded || workspace === undefined) return
      room.retryBlockedRead()
      if (!following) return
      if (workspace.lastMessageSeq > room.readPosition) void room.markRead(workspace.lastMessageSeq)
    },
  )

  watch(
    () =>
      agents
        .filter((agent) => agent.status === 'active')
        .map((agent) => agent.agentId)
        .join('\u0000'),
    () => {
      room.setAgentRegistry(
        agents.filter((agent) => agent.status === 'active').map((agent) => agent.agentId),
      )
    },
  )

  function memberLook(member: Pick<WorkspaceMemberView, 'agentId' | 'avatar'>) {
    return agentIdentity(
      member.agentId,
      { kind: 'working', main: member.agentId === mainAgentId },
      member.avatar,
    )
  }

  function agentLook(agentId: string) {
    const member = memberMap.get(agentId)
    if (member !== undefined) return { member, look: memberLook(member) }
    const summary = agents.find((agent) => agent.agentId === agentId)
    if (summary !== undefined) {
      return {
        member: {
          agentId,
          displayName: summary.displayName,
          status: summary.status,
          avatar: summary.avatar,
        },
        look: agentIdentity(
          agentId,
          { kind: summary.kind, main: agentId === mainAgentId },
          summary.avatar,
        ),
      }
    }
    return {
      member: { agentId, displayName: '削除されたエージェント', status: 'deleted' as const },
      look: agentIdentity(agentId, { kind: 'working' }),
    }
  }

  function chatWith(member: Pick<WorkspaceMemberView, 'agentId' | 'status'>): string | undefined {
    return member.status === 'deleted' || member.status === 'deleting' ? undefined : member.agentId
  }

  function messageById(messageId: string | undefined) {
    if (messageId === undefined) return undefined
    return messages.find((message) => message.messageId === messageId)
  }

  function authorName(messageId: string | undefined): string {
    const target = messageById(messageId)
    if (target === undefined) return ''
    if (target.actor.kind === 'operator') return 'あなた'
    if (target.actor.kind === 'agent') return target.actor.displayName
    return 'システム'
  }

  function mentionNames(agentIds: readonly string[]): string {
    return agentIds.map((agentId) => `@${agentLook(agentId).member.displayName}`).join(' ')
  }

  function setDraft(value: string): void {
    if (outgoing === undefined) room.setDraft(workspaceId, value)
    else room.typeWhileSending(workspaceId, value)
  }

  function messageTurns(messageId: string) {
    return turns.filter((turn) => turn.messageId === messageId)
  }

  function isLatestAttempt(turn: { messageId: string; agentId: string; attempt: number }): boolean {
    return !turns.some(
      (other) =>
        other.messageId === turn.messageId &&
        other.agentId === turn.agentId &&
        other.attempt > turn.attempt,
    )
  }

  function speaksNext(turn: (typeof turns)[number]): boolean {
    return (
      turn.state === 'pending' &&
      turn.optional !== true &&
      !activeTurns.some(
        (other) =>
          other.messageId === turn.messageId &&
          (other.state === 'running' || (other.slot ?? 0) < (turn.slot ?? 0)),
      )
    )
  }

  function retryable(turn: { state: string; messageId: string; agentId: string; attempt: number }) {
    return (
      (turn.state === 'failed' || turn.state === 'cancelled') &&
      isLatestAttempt(turn) &&
      !archived &&
      activeMembers.some((member) => member.agentId === turn.agentId) &&
      !messages.some(
        (message) =>
          message.actor.kind === 'agent' &&
          message.actor.agentId === turn.agentId &&
          message.replyToMessageId === turn.messageId,
      )
    )
  }

  let sentIn = ''
  /** Shown above the input; a notice is only for someone who has left this workspace. */
  function reportSend(id: string, reason: string, what = ''): void {
    room.setSendProblem(id, what + reason)
    if (disposed)
      toast(`「${sentIn}」でメッセージを送信できませんでした`, {
        description: reason,
        variant: 'destructive',
      })
  }

  async function send(forcedMention?: string): Promise<void> {
    const id = workspaceId
    if (sending || archived || room.workspaceId !== id) return
    const content = draft.trim()
    if ((content.length === 0 && room.files(id).length === 0) || tooLong) return
    const draftBefore = room.draft(id)
    const draftFilesBefore = room.files(id)
    const everyoneBefore = everyoneEpoch
    const replyBefore = room.replyTarget(id)
    const sendEveryone = everyone && replyBefore === undefined
    const picked = sendEveryone ? undefined : forcedMention
    const mentionsBefore = room.mentions(id)
    const lostRecipients = sendEveryone ? [] : room.lostRecipients(id)
    const selection = sendEveryone ? [] : [...room.chosenRecipients(id)]
    const mentions = sendEveryone ? [] : picked === undefined ? [...mentionsBefore] : [picked]
    const replyToMessageId = replyBefore?.messageId
    const replyAgentId = replyBefore?.actor.kind === 'agent' ? replyBefore.actor.agentId : undefined
    const choiceRequired = lostRecipients.length > 0
    const composer = { draftBefore, mentionsBefore, everyoneBefore }
    const pending = room.pendingSend(id)
    const pendingQueues = room.participationSaves(id)
    const addressed =
      sendEveryone || mentions.length > 0 || replyAgentId !== undefined || choiceRequired
    sentIn = workspace?.name ?? name ?? 'ワークスペース'
    fileError = undefined
    room.startSending(id, { content, mentions, everyone: sendEveryone, files: draftFilesBefore })
    void tick().then(() => jumpToLatest())
    try {
      if (
        pending !== undefined &&
        repeatsPendingSend(pending, {
          content,
          everyone: sendEveryone,
          selection,
          picked,
          replyToMessageId,
          fileIds: sharedFileIds(draftFilesBefore),
        }) &&
        draftFilesBefore.every((file) => 'artifactId' in file)
      ) {
        await deliver(id, pending, composer)
        return
      }
      if (addressed) {
        const problem = recipientProblem(
          mentions,
          replyAgentId,
          agents,
          room.workspace?.members ?? [],
          choiceRequired,
        )
        if (problem === 'picker') {
          picker = 'send'
          return
        }
        if (problem !== undefined) {
          reportSend(
            id,
            problem === 'mention'
              ? '宛先のメンバーは現在利用できないため送信できません。宛先を確認してから送信してください。'
              : problem === 'reply'
                ? '返信先のメンバーは現在利用できないため送信できません。返信先を解除するか、別の宛先を選んでください。'
                : '返信できるメンバーがいません。メンバーの一時停止を解除するか、メンバーを追加してください。',
          )
          return
        }
      } else {
        await Promise.allSettled(pendingQueues)
      }
      let fileIds: string[]
      const uploading = new AbortController()
      try {
        const shared = await shareRoomFiles(id, draftFilesBefore, {
          signal: uploading.signal,
          onprogress: (sent) =>
            room.setUpload(id, sent < 1 ? { sent, cancel: () => uploading.abort() } : undefined),
        })
        room.setFiles(id, shared)
        fileIds = sharedFileIds(shared)
      } catch (error) {
        if (uploading.signal.aborted) return
        reportSend(id, formatFailureReason(error), 'ファイルを添付できませんでした。')
        return
      }
      const request: PendingSend = {
        requestId: crypto.randomUUID(),
        content,
        mentions,
        everyone: sendEveryone,
        selection,
        fileIds,
        ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
      }
      room.setPendingSend(id, request)
      await deliver(id, request, composer)
    } finally {
      room.finishSending(id)
    }
  }

  async function deliver(
    id: string,
    request: PendingSend,
    composer: {
      draftBefore: string
      mentionsBefore: readonly string[]
      everyoneBefore: number | null
    },
  ): Promise<void> {
    const {
      requestId,
      content,
      mentions,
      everyone: sendEveryone,
      replyToMessageId,
      fileIds,
    } = request
    const { draftBefore, mentionsBefore, everyoneBefore } = composer
    const routeEpoch = room.snapshotEpoch
    const emptyComposer = () => {
      if (room.draft(id) === draftBefore) room.setDraft(id, '')
      if (everyoneEpoch === everyoneBefore) everyoneEpoch = null
      const currentMentions = room.mentions(id)
      if (
        currentMentions.length === mentionsBefore.length &&
        currentMentions.every((item, index) => item === mentionsBefore[index])
      ) {
        room.setMentions(id, [])
      }
      if (room.replyTarget(id)?.messageId === replyToMessageId) {
        room.setReplyTarget(id, undefined)
      }
    }
    picker = undefined
    try {
      const result = await answerWithin(
        sendWorkspaceMessage({
          workspaceId: id,
          requestId,
          content,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          ...(mentions.length > 0 ? { mentions } : {}),
          ...(sendEveryone ? { everyone: true } : {}),
          ...(fileIds.length > 0 ? { fileIds } : {}),
          ...(replyToMessageId !== undefined ? { replyToMessageId } : {}),
        }),
      )
      const ownsRequest = room.pendingSend(id)?.requestId === requestId
      room.clearPendingSend(id, requestId)
      if (sharedFileIds(room.files(id)).join() === fileIds.join()) room.setFiles(id, [])
      room.applyEvent({ type: 'message', workspaceId: id, message: result.message })
      for (const turn of result.turns) room.applyEvent({ type: 'turn', workspaceId: id, turn })
      if (room.workspaceId === id) jumpToLatest()
      for (const turn of result.cancelledTurns ?? []) {
        room.applyEvent({ type: 'turn', workspaceId: id, turn })
      }
      if (room.snapshotEpoch === routeEpoch) {
        room.applyEvent({
          type: 'route',
          workspaceId: id,
          messageId: result.message.messageId,
          active: result.routing === true,
        })
      }
      if (result.needsMemberSelection) {
        if (ownsRequest && room.draft(id) === draftBefore) room.setDraft(id, '')
        toast('メッセージの宛先を確定できませんでした', {
          description: '送信済みのメッセージに返信して宛先を選んでください。',
          variant: 'destructive',
        })
        return
      }
      if (ownsRequest) emptyComposer()
    } catch (error) {
      if (room.workspaceId === id && messages.some((message) => message.requestId === requestId)) {
        room.clearPendingSend(id, requestId)
        if (sharedFileIds(room.files(id)).join() === fileIds.join()) room.setFiles(id, [])
        emptyComposer()
        return
      }
      // The service looks up the request before it checks anything else, so a refusal means the
      // message was never saved and the next attempt may choose recipients again.
      if (isHttpError(error, 400)) room.clearPendingSend(id, requestId)
      if (!disposed && reasonOf(error).includes('workspace_member_selection_required')) {
        picker = 'send'
        return
      }
      reportSend(
        id,
        formatFailureReason(error),
        reasonOf(error).includes('no_answer') ? '' : '送信できませんでした。',
      )
    }
  }

  async function stopTurn(turnId: string): Promise<void> {
    const id = workspaceId
    try {
      const stopped = await answerWithin(stopWorkspace({ workspaceId: id, turnId }))
      for (const turn of stopped.turns) room.applyEvent({ type: 'turn', workspaceId: id, turn })
      for (const messageId of stopped.cancelledRouteMessageIds ?? []) {
        room.applyEvent({ type: 'route', workspaceId: id, messageId, active: false })
      }
    } catch (error) {
      toastFailure(
        { refused: '返信を停止できませんでした', unknown: '返信を停止できたか分かりません' },
        error,
      )
    }
  }

  async function stopAll(): Promise<void> {
    const id = workspaceId
    try {
      const stopped = await answerWithin(stopWorkspace({ workspaceId: id }))
      for (const turn of stopped.turns) room.applyEvent({ type: 'turn', workspaceId: id, turn })
      for (const messageId of stopped.cancelledRouteMessageIds ?? []) {
        room.applyEvent({ type: 'route', workspaceId: id, messageId, active: false })
      }
    } catch (error) {
      toastFailure(
        { refused: '返信を停止できませんでした', unknown: '返信を停止できたか分かりません' },
        error,
      )
    }
  }

  const repeatable = createRepeatable()

  async function retry(turnId: string): Promise<void> {
    const id = workspaceId
    try {
      const result = await repeatable(['retry', id, turnId], (requestId) =>
        retryWorkspaceTurn({ workspaceId: id, requestId, turnId }),
      )
      room.applyEvent({ type: 'turn', workspaceId: id, turn: result.turn })
    } catch (error) {
      toastFailure(
        { refused: '返信を再試行できませんでした', unknown: '返信を再試行できたか分かりません' },
        error,
      )
    }
  }

  function chooseRecipient(agentId: string): void {
    if (sending) return
    if (picker === 'send') {
      void send(agentId)
      return
    }
    everyoneEpoch = null
    room.toggleMention(workspaceId, agentId)
  }

  function toggleEveryone(): void {
    everyoneEpoch = everyone ? null : room.membershipEpoch
    room.setMentions(workspaceId, [])
    room.setReplyTarget(workspaceId, undefined)
  }

  async function finishPicking(): Promise<void> {
    picker = undefined
    await tick()
    composerBox?.focus()
  }

  function replyTo(message: (typeof messages)[number]): void {
    const current = room.replyTarget(workspaceId)
    if (current?.messageId === message.messageId) {
      room.setReplyTarget(workspaceId, undefined)
    } else {
      everyoneEpoch = null
      room.setReplyTarget(workspaceId, message)
    }
    void tick().then(() => composerBox?.focus())
  }

  function openEdit(): void {
    if (workspace === undefined) return
    editBase = { name: workspace.name, instructions: workspace.instructions }
    editName = editBase.name
    editInstructions = editBase.instructions
    editOpen = true
  }

  async function saveEdit(): Promise<void> {
    const id = workspaceId
    if (workspace === undefined || saving || editIssue !== undefined) return
    // Send only what was edited here, so an edit made elsewhere to the other field is kept.
    const change = {
      ...(editName.trim() === editBase.name ? {} : { name: editName }),
      ...(editInstructions === editBase.instructions ? {} : { instructions: editInstructions }),
    }
    if (Object.keys(change).length === 0) {
      editOpen = false
      return
    }
    saving = true
    try {
      const updated = await repeatable(['update', id, change], (requestId) =>
        updateWorkspace({ workspaceId: id, requestId, ...change }),
      )
      room.setWorkspace(updated)
      if (room.workspaceId === id) editOpen = false
      onupdated?.()
    } catch (error) {
      toastFailure(
        {
          refused: 'ワークスペースを更新できませんでした',
          unknown: 'ワークスペースを更新できたか分かりません',
        },
        error,
      )
    } finally {
      saving = false
    }
  }

  async function toggleArchive(): Promise<void> {
    const id = workspaceId
    const wasArchived = archived
    if (workspace === undefined || saving) return
    saving = true
    try {
      const updated = await repeatable(['archive', id, wasArchived], (requestId) =>
        (wasArchived ? restoreWorkspace : archiveWorkspace)({ workspaceId: id, requestId }),
      )
      room.setWorkspace(updated)
      everyoneEpoch = null
      onupdated?.()
    } catch (error) {
      const action = wasArchived ? '復元' : 'アーカイブ'
      toastFailure(
        {
          refused: `ワークスペースを${action}できませんでした`,
          unknown: `ワークスペースを${action}できたか分かりません`,
        },
        error,
      )
    } finally {
      saving = false
    }
  }

  async function saveMembers(memberIds: string[]): Promise<void> {
    const id = workspaceId
    if (workspace === undefined || saving) return
    saving = true
    try {
      const expectedMemberIds = workspace.members.map((member) => member.agentId)
      const updated = await repeatable(['members', id, memberIds, expectedMemberIds], (requestId) =>
        changeWorkspaceMembers({ workspaceId: id, requestId, memberIds, expectedMemberIds }),
      )
      room.setWorkspace(updated)
      onupdated?.()
    } catch (error) {
      toastFailure(
        {
          refused: 'メンバーを変更できませんでした',
          unknown: 'メンバーを変更できたか分かりません',
        },
        error,
      )
    } finally {
      saving = false
    }
  }

  function saveParticipation(
    agentId: string,
    participation: WorkspaceMemberView['participation'],
  ): Promise<void> {
    const id = workspaceId
    return room.queueParticipationSave(id, agentId, async () => {
      // The room may have changed while an earlier save was pending.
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
        await repeatable(['participation', id, agentId, participation], (requestId) =>
          setWorkspaceMemberParticipation({ workspaceId: id, requestId, agentId, participation }),
        )
        onupdated?.()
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
        toastFailure(
          {
            refused: '参加スタイルを変更できませんでした',
            unknown: '参加スタイルを変更できたか分かりません',
          },
          error,
        )
      }
    })
  }

  function removeMember(agentId: string): void {
    if (workspace === undefined) return
    const next = workspace.members.map((member) => member.agentId).filter((id) => id !== agentId)
    if (next.length === 0) return
    void saveMembers(next)
  }

  function addMember(agentId: string): void {
    if (workspace === undefined) return
    const { members } = workspace
    void saveMembers(
      singleMemberReplacementNeeded(members, agents)
        ? [agentId]
        : [...members.map((member) => member.agentId), agentId],
    )
  }

  const showOutgoing = $derived(
    outgoing !== undefined &&
      !messages.some((message) => message.requestId === room.pendingSend(workspaceId)?.requestId),
  )
  const replyTarget = $derived(room.replyTarget(workspaceId))
  const selectedIds = $derived(room.mentions(workspaceId))
  const recipient = $derived(
    everyone
      ? '全員'
      : selectedIds.length > 1
        ? `${selectedIds.length}人`
        : memberMap.get(selectedIds[0] ?? '')?.displayName,
  )
  const atLimit = $derived(selectedIds.length >= WORKSPACE_MENTION_LIMIT)
  const showRecipients = $derived(
    (workspace?.members.length ?? 0) > 1 ||
      activeMembers.some((member) => member.participation === 'mentioned') ||
      recipient !== undefined ||
      room.lostRecipients(workspaceId).length > 0 ||
      picker === 'send',
  )
  const tooLong = $derived(draft.trim() !== '' && !v.is(MessageContent, draft.trim()))
  const canSend = $derived(
    (draft.trim().length > 0 || room.files(workspaceId).length > 0) &&
      !tooLong &&
      !sending &&
      !archived,
  )
  const optionClass =
    'w-full justify-start px-2 text-sm aria-pressed:bg-live-soft aria-pressed:text-live'
</script>

<svelte:window ondragover={drop.ondragover} ondragleave={drop.ondragleave} ondrop={drop.ondrop} />

{#snippet prose(content: string, streaming = false)}
  {#if typeof Streamdown === 'function'}
    <Streamdown {content} {streaming} />
  {:else}
    <p class="whitespace-pre-wrap">{content}</p>
  {/if}
{/snippet}

{#snippet destination(message: { everyone?: boolean; mentions: readonly string[] })}
  {#if message.everyone}
    <p class="text-xs text-muted-foreground">宛先: 全員</p>
  {:else if message.mentions.length > 0}
    <p class="max-w-3/4 text-end text-xs wrap-anywhere text-muted-foreground">
      宛先: {mentionNames(message.mentions)}
    </p>
  {/if}
{/snippet}

{#snippet ownText(text: string, files: readonly { fileId?: string; filename: string }[])}
  {#if text !== ''}<UserText {text} />{/if}{#each files as file (file)}
    {const { fileId, filename } = $derived(file)}
    {#if fileId === undefined}
      <span class="flex items-center gap-1.5 text-sm">
        <Paperclip class="size-4 shrink-0" aria-hidden="true" />{filename}
      </span>
    {:else}
      <button
        type="button"
        class="flex items-center gap-1.5 text-start text-sm underline-offset-4 hover:underline pointer-coarse:min-h-11"
        onclick={() => openFileFrom({ fileId })}
      >
        <Paperclip class="size-4 shrink-0" aria-hidden="true" />{filename}
      </button>
    {/if}
  {/each}
{/snippet}

{#snippet replyButton(message: (typeof messages)[number])}
  <Button
    variant="ghost"
    size="icon-sm"
    class="rounded-full text-muted-foreground opacity-70 group-hover:opacity-100 focus-visible:opacity-100"
    aria-label="このメッセージに返信"
    onclick={() => replyTo(message)}
  >
    <Reply class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
  </Button>
{/snippet}

{#snippet directButton(message: (typeof messages)[number], agentId: string | undefined)}
  {const request = $derived(requestBehind(messages, message))}
  {#if ondirect && agentId !== undefined && request !== undefined}
    <Button
      variant="ghost"
      size="icon-sm"
      class="rounded-full text-muted-foreground opacity-70 group-hover:opacity-100 focus-visible:opacity-100"
      aria-label="個別の会話で頼む"
      title="個別の会話で頼む"
      disabled={handingOver}
      onclick={() => void handOver(agentId, request)}
    >
      <Forward class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
    </Button>
  {/if}
{/snippet}

{#snippet workButton(message: (typeof messages)[number], memberId?: string)}
  {const request = $derived(requestBehind(messages, message))}
  {#if request !== undefined && hasRequestText(request)}
    <Button
      variant="ghost"
      size="icon-sm"
      class="rounded-full text-muted-foreground opacity-70 group-hover:opacity-100 focus-visible:opacity-100"
      aria-label={memberId === undefined ? 'このメッセージで作業を依頼' : '作業を依頼'}
      title={memberId === undefined ? 'このメッセージで作業を依頼' : '作業を依頼'}
      disabled={archived}
      onclick={() => requestWorkFrom(request.messageId, memberId)}
    >
      <ClipboardPlus class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
    </Button>
  {/if}
{/snippet}

{#snippet retryButton(turnId: string)}
  <Button variant="secondary" size="sm" class="text-foreground" onclick={() => void retry(turnId)}>
    <RotateCcw class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
    再試行
  </Button>
{/snippet}

<main
  aria-label={`${workspace?.name ?? name ?? 'ワークスペース'}の会話`}
  class={cn('flex min-h-0 min-w-0 flex-col bg-background', fileOnly ? 'w-0' : 'flex-1')}
>
  <header
    class={cn(
      'shrink-0 items-center gap-2 border-b px-4 py-2 sm:px-6',
      fileOnly ? 'hidden' : 'flex',
    )}
  >
    {#if onback && phone.current && !fileDetailOpen}
      <Button
        variant="ghost"
        size="icon-sm"
        class="rounded-full"
        aria-label="一覧に戻る"
        onclick={onback}
      >
        <ChevronLeft aria-hidden="true" strokeWidth={1.75} />
      </Button>
    {/if}
    <div class="flex min-w-0 flex-1 items-baseline gap-2">
      <h1 class="min-w-0 truncate text-lg/6 font-semibold tracking-tight">
        {workspace?.name ?? name ?? 'ワークスペース'}
      </h1>
      {#if workspace?.status === 'archived'}
        <span class="shrink-0 text-xs text-muted-foreground">アーカイブ済み</span>
      {:else if workspace?.working}
        <span class="shrink-0 text-xs text-muted-foreground">返信中</span>
      {/if}
    </div>
    <Button
      variant="ghost"
      size="icon"
      class={cn('rounded-full xl:hidden', fileDetailOpen && 'hidden')}
      aria-label="メンバーと詳細"
      aria-haspopup="dialog"
      onclick={() => (detailsOpen = true)}
    >
      <Info aria-hidden="true" strokeWidth={1.75} />
    </Button>
  </header>

  <div class="flex min-h-0 flex-1">
    <div class={cn('min-w-0 flex-1 flex-col', fileOnly ? 'hidden' : 'flex')}>
      <div class="relative flex min-h-0 flex-1 flex-col">
        <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users must be able to scroll a transcript containing only text.) -->
        <div
          role="region"
          aria-label="会話履歴"
          tabindex="0"
          class="relative min-h-0 flex-1 scrollbar-thin overflow-y-auto overscroll-contain px-4 py-5 sm:scrollbar-gutter-stable sm:px-6"
        >
          <div
            {@attach latest.follow}
            class="mx-auto flex min-h-full w-full max-w-conversation flex-col gap-4"
          >
            {#if !room.loaded}
              <ConversationLoading onretry={onreload} />
            {:else if messages.length === 0 && !showOutgoing}
              <div class="flex flex-col items-center gap-2 py-16 text-center">
                <UsersRound
                  class="size-8 text-muted-foreground"
                  aria-hidden="true"
                  strokeWidth={1.5}
                />
                <p class="text-sm text-muted-foreground">最初のメッセージを送ってみましょう。</p>
              </div>
            {:else}
              {#if room.hasOlder}
                <div class="flex justify-center">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={room.loadingOlder}
                    onclick={() => void loadOlder()}
                  >
                    {room.loadingOlder ? '読み込み中…' : '以前のメッセージを読み込む'}
                  </Button>
                </div>
              {/if}
              <ol class="flex flex-col gap-4">
                {#each messages as message (message.messageId)}
                  {const target = $derived(messageById(message.replyToMessageId))}
                  {const turnItems = $derived(messageTurns(message.messageId))}
                  <li
                    data-message-id={message.messageId}
                    tabindex="-1"
                    class={cn(
                      'flex flex-col gap-2 outline-none',
                      markedMessageId === message.messageId &&
                        'rounded-2xl ring-2 ring-live/60 ring-offset-4 ring-offset-background',
                    )}
                  >
                    <div
                      class={cn(
                        'group flex flex-col gap-1',
                        message.actor.kind === 'operator' ? 'items-end' : 'items-start',
                      )}
                    >
                      {#if
                        target !== undefined &&
                        (message.actor.kind === 'operator' || target.seq < message.seq - 1)
                      }
                        <Button
                          variant="ghost"
                          size="sm"
                          class="-mx-2 -my-1 h-auto max-w-3/4 px-2 py-1 text-xs font-normal text-muted-foreground"
                          onclick={() => showReplied(target.messageId)}
                        >
                          <span class="truncate">
                            {authorName(target.messageId)}への返信: {quoted(target)}
                          </span>
                        </Button>
                      {/if}
                      {#if message.actor.kind === 'operator'}
                        {@render destination(message)}
                        <div class="flex w-full items-end justify-end gap-1">
                          {@render replyButton(message)}
                          {@render workButton(message)}
                          <Message role="user" class="ms-0">
                            {@render ownText(message.content, message.files ?? [])}
                          </Message>
                        </div>
                      {:else if message.actor.kind === 'agent'}
                        {const info = $derived(agentLook(message.actor.agentId))}
                        <div class="flex max-w-full flex-col gap-0.5">
                          <Message
                            role="peer"
                            from={{ ...info.look, name: message.actor.displayName, pose: 'idle' }}
                            chatWith={chatWith(info.member)}
                          >
                            {@render prose(message.content)}
                          </Message>
                          <div class="ms-10 flex items-center">
                            {@render replyButton(message)}
                            {@render workButton(message, message.actor.agentId)}
                            {@render directButton(message, chatWith(info.member))}
                            <CopyButton
                              compact
                              markdown={message.content}
                              what={`${message.actor.displayName}の返信`}
                            />
                          </div>
                        </div>
                      {:else}
                        <p
                          class="max-w-full rounded-2xl bg-muted px-3.5 py-2 text-sm wrap-anywhere text-muted-foreground"
                        >
                          {message.content}
                        </p>
                      {/if}
                    </div>
                    {#if message.context}
                      <p
                        class="flex items-center justify-center gap-2 text-xs text-muted-foreground before:w-5 before:border-t after:w-5 after:border-t"
                      >
                        メモを読み込みました
                      </p>
                    {/if}

                    {#each
                      works.filter((work) =>
                        message.actor.kind === 'operator'
                          ? work.sourceMessageId === message.messageId
                          : message.actor.kind === 'agent' &&
                            work.reportMessageId === message.messageId,
                      ) as work (work.workId)
                    }
                      {const info = $derived(agentLook(work.assigneeAgentId))}
                      <div
                        class={cn(
                          'flex',
                          message.actor.kind === 'operator' ? 'justify-end' : 'justify-start',
                        )}
                      >
                        <button
                          type="button"
                          class="flex w-fit max-w-full min-w-0 items-center gap-2 rounded-full border bg-card px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted"
                          onclick={() => openWorkDetail(work.workId)}
                        >
                          <span class="shrink-0 font-semibold text-foreground">作業</span>
                          <span class="min-w-0 truncate">{work.title}</span>
                          <span class="max-w-[25%] truncate">{info.member.displayName}</span>
                          <WorkStatusLabel status={work.status} />
                        </button>
                      </div>
                    {/each}
                    {#if message.workId !== undefined}
                      <WorkFileLinks
                        {workspaceId}
                        workId={message.workId}
                        epoch={room.workFileEpoch(message.workId)}
                        onselect={openFileFrom}
                      />
                    {/if}
                    {#if room.routingMessageIds.includes(message.messageId)}
                      <div class="flex items-center gap-1.5 text-sm text-muted-foreground">
                        <UsersRound class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
                        <span>宛先を検討中…</span>
                      </div>
                    {/if}

                    {#each turnItems as turn (turn.turnId)}
                      {const info = $derived(agentLook(turn.agentId))}
                      {#if turn.state === 'running' || speaksNext(turn)}
                        <div class="flex items-end gap-1">
                          {#if turn.partialText !== undefined && turn.partialText.length > 0}
                            <Message
                              role="peer"
                              from={{ ...info.look, name: info.member.displayName, pose: 'idle' }}
                              chatWith={chatWith(info.member)}
                              streaming
                            >
                              {@render prose(turn.partialText, true)}
                            </Message>
                          {:else}
                            {const tool = $derived(room.toolInUse(turn.turnId))}
                            <Message
                              role="thinking"
                              class="min-w-0 wrap-anywhere text-muted-foreground"
                              typing
                            >
                              {turn.optional
                                ? `${info.member.displayName} が補足を検討中…`
                                : `${info.member.displayName} が${tool ? formatToolActivity(tool) : '返信中'}…`}
                            </Message>
                          {/if}
                          {#if turn.state === 'running'}
                            {const stopsRound = $derived(
                              activeTurns.some(
                                (other) =>
                                  other.turnId !== turn.turnId &&
                                  other.messageId === turn.messageId &&
                                  other.roundId === turn.roundId &&
                                  (other.slot ?? 0) > (turn.slot ?? 0) &&
                                  other.attempt === 1,
                              ),
                            )}
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              class="rounded-full"
                              aria-label={
                                stopsRound
                                  ? 'このラウンドの返信を停止'
                                  : `${info.member.displayName} の返信を停止`
                              }
                              title={
                                stopsRound
                                  ? 'このラウンドの返信を停止'
                                  : `${info.member.displayName} の返信を停止`
                              }
                              onclick={() => void stopTurn(turn.turnId)}
                            >
                              <Square class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
                            </Button>
                          {/if}
                        </div>
                      {:else if turn.state === 'failed'}
                        <div
                          class="flex flex-wrap items-center gap-2 text-sm wrap-anywhere text-destructive"
                        >
                          <span>
                            {info.member.displayName} の返信に失敗しました。{formatFailureCause(
                              turn.error,
                            ) ?? ''}
                          </span>
                          <CredentialsLink failure={turn.error} />
                          {#if onchoosemodel && isModelFailure(turn.error)}
                            <Button
                              size="sm"
                              variant="secondary"
                              onclick={() => onchoosemodel(turn.agentId)}
                            >
                              モデルを変更
                            </Button>
                          {/if}
                          {#if retryable(turn)}
                            {@render retryButton(turn.turnId)}
                          {/if}
                        </div>
                      {:else if turn.state === 'cancelled' && retryable(turn)}
                        <div
                          class="flex flex-wrap items-center gap-2 text-sm wrap-anywhere text-muted-foreground"
                        >
                          <span>{info.member.displayName} の返信を停止しました。</span>
                          {@render retryButton(turn.turnId)}
                        </div>
                      {/if}
                    {/each}
                  </li>
                {/each}
                {#if showOutgoing && outgoing}
                  <li class="flex flex-col items-end gap-1">
                    {@render destination(outgoing)}
                    <Message role="user">
                      {@render ownText(
                        outgoing.content,
                        outgoing.files.map(({ filename }) => ({ filename })),
                      )}
                    </Message>
                    <SendingNote sent={outgoing.upload?.sent} oncancel={outgoing.upload?.cancel} />
                  </li>
                {/if}
              </ol>
            {/if}
            {#if panel !== 'work' || workDetailOpen || (!desktop.current && !detailsOpen)}
              {@render workLoadError()}
            {/if}
            {#each waiting as work (work.workId)}
              <WorkDecision
                {work}
                author={
                  agents.find((agent) => agent.agentId === work.assigneeAgentId)?.displayName ??
                  '担当者'
                }
                refresh={() => worksQuery.refresh()}
                open={() => openWorkDetail(work.workId)}
              />
            {/each}
          </div>
        </div>
        {#if !following}
          <Button
            variant="secondary"
            size="sm"
            class={cn(
              'absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-sm',
              waiting.length > 0 && 'border-live/40 text-live hover:bg-live-soft',
            )}
            onclick={() => jumpToLatest()}
          >
            <ArrowDown aria-hidden="true" />
            {waiting.length > 0 ? `確認待ちの作業 ${waiting.length}件を見る` : '最新へ'}
          </Button>
        {/if}
      </div>

      <div class="shrink-0 bg-background px-4 pt-3 pb-composer sm:px-6">
        <div role="status" class="mx-auto max-w-composer has-[>div]:mb-3">
          {#if disconnected}<DisconnectedCallout />{/if}
        </div>
        {#if archived}
          <div class="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 py-1">
            <p class="text-sm text-muted-foreground">
              アーカイブ済みのため新しいメッセージは送れません。
            </p>
            <Button
              size="sm"
              variant="secondary"
              disabled={saving}
              onclick={() => void toggleArchive()}
            >
              復元
            </Button>
          </div>
        {:else}
          {#if replyTarget !== undefined}
            <div class="mb-2 flex items-center gap-2 rounded-lg bg-muted px-3 py-1.5 text-xs">
              <Reply
                class="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden="true"
                strokeWidth={1.75}
              />
              <span class="min-w-0 flex-1 truncate">
                {authorName(replyTarget.messageId)}: {quoted(replyTarget)}
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                class="-my-1.5 -me-2 rounded-full text-muted-foreground hover:text-foreground"
                aria-label="返信先を解除"
                onclick={() => room.setReplyTarget(workspaceId, undefined)}
              >
                <X class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
              </Button>
            </div>
          {/if}
          <div class="mx-auto w-full max-w-composer">
            {#if tooLong}
              <p id={`${id}-length`} role="status" class="px-3 pb-2 text-xs text-destructive">
                送信するにはメッセージを{MESSAGE_CONTENT_MAX_LENGTH.toLocaleString(
                  'ja-JP',
                )}文字以内に短くしてください。
              </p>
            {/if}
            {#if fileError !== undefined}
              <p role="alert" class="px-3 pb-2 text-xs text-destructive">{fileError}</p>
            {/if}
            {#if sendProblem !== undefined}
              <p role="alert" class="px-3 pb-2 text-xs wrap-anywhere text-destructive">
                {sendProblem}
              </p>
            {/if}
            {#if draftFiles.length > 0}
              <div class="px-3 pb-2">
                <AttachmentChips files={draftFiles} onremove={removeFile} />
              </div>
            {/if}
            <form
              class={cn(
                'flex items-end gap-1 rounded-3xl border bg-background p-2 shadow-lg transition-colors focus-within:border-live',
                drop.dragging && 'border-dashed border-ring',
              )}
              onsubmit={(event) => {
                event.preventDefault()
                void send()
              }}
            >
              <input
                type="file"
                multiple
                hidden
                bind:this={filePicker}
                onchange={(event) => {
                  if (event.currentTarget.files?.length) addFiles(event.currentTarget.files)
                  event.currentTarget.value = ''
                }}
              />
              <Button
                variant="ghost"
                size="icon"
                class="self-start rounded-full text-muted-foreground"
                aria-label="ファイルを添付"
                title="ファイルを添付（貼り付けやドラッグ＆ドロップもできます）"
                disabled={sending}
                onclick={() => filePicker?.click()}
              >
                <Paperclip aria-hidden="true" strokeWidth={1.75} />
              </Button>
              {#if showRecipients}
                <Popover.Root
                  bind:open={
                    () => picker !== undefined,
                    (open) => (picker = open ? (picker ?? 'select') : undefined)
                  }
                >
                  <Popover.Trigger
                    variant="ghost"
                    disabled={sending}
                    size={recipient ? 'default' : 'icon'}
                    aria-label={recipient ? `宛先を変更: ${recipient}` : '宛先を選択'}
                    class={cn(
                      'self-start rounded-full',
                      recipient
                        ? 'max-w-1/3 bg-live-soft px-2.5 text-sm text-live hover:bg-live-soft'
                        : 'text-muted-foreground',
                    )}
                  >
                    {#if recipient}
                      <span class="truncate">@{recipient}</span>
                    {:else}
                      <AtSign aria-hidden="true" strokeWidth={1.75} />
                    {/if}
                  </Popover.Trigger>
                  <Popover.Content class="w-60" role="group" aria-label="宛先">
                    <div
                      class="flex items-center justify-between ps-2 text-xs text-muted-foreground"
                    >
                      {#if picker === 'send'}
                        <p class="py-1.5">誰に送信しますか？</p>
                      {:else}
                        宛先を選択
                        <Button variant="ghost" size="sm" class="text-live" onclick={finishPicking}>
                          完了
                        </Button>
                      {/if}
                    </div>
                    {#if picker !== 'send' && activeMembers.length > 1}
                      <Button
                        variant="ghost"
                        class={optionClass}
                        aria-pressed={everyone}
                        onclick={toggleEveryone}
                        disabled={sending}
                      >
                        <UsersRound class="size-5" aria-hidden="true" strokeWidth={1.75} />
                        全員
                        {#if everyone}<Check class="ms-auto" aria-hidden="true" />{/if}
                      </Button>
                      <hr class="mx-2 my-1" />
                    {/if}
                    <div class="max-h-[min(16rem,40dvh)] overflow-y-auto overscroll-contain">
                      {#each activeMembers as member, index (member.agentId)}
                        {const selected = $derived(selectedIds.includes(member.agentId))}
                        <Button
                          variant="ghost"
                          class={optionClass}
                          data-autofocus={index === 0 ? '' : undefined}
                          aria-pressed={picker === 'send' ? undefined : selected}
                          disabled={sending || (picker !== 'send' && atLimit && !selected)}
                          onclick={() => chooseRecipient(member.agentId)}
                        >
                          <AgentAvatar {...memberLook(member)} size={20} badge={false} />
                          <span class="truncate">{member.displayName}</span>
                          {#if picker === 'send'}
                            <span class="shrink-0 text-xs text-muted-foreground">に送信</span>
                          {:else if selected}
                            <Check class="ms-auto" aria-hidden="true" />
                          {/if}
                        </Button>
                      {:else}
                        <p class="px-2 py-1.5 text-sm">現在送信できるメンバーがいません。</p>
                      {/each}
                    </div>
                    {#if atLimit && picker !== 'send'}
                      <p role="status" class="px-2 py-1.5 text-xs/5 text-muted-foreground">
                        選択できる宛先は最大{
                          WORKSPACE_MENTION_LIMIT
                        }人です。外すと別のメンバーを選べます。
                      </p>
                    {/if}
                  </Popover.Content>
                </Popover.Root>
              {/if}
              <Textarea
                bind:ref={composerBox}
                value={outgoing === undefined ? draft : outgoing.typed}
                rows={1}
                placeholder={drop.dragging ? 'ここにドロップして添付' : 'メッセージを入力…'}
                onpaste={(event) => {
                  if (!sending) pasteFiles(event, addFiles)
                }}
                aria-label="メッセージ"
                aria-invalid={tooLong}
                aria-describedby={tooLong ? `${id}-length` : undefined}
                class="max-h-32 min-h-8 flex-1 resize-none self-center overscroll-y-contain border-0 bg-transparent px-2 py-1 text-base/6 shadow-none outline-none placeholder-shown:truncate"
                oninput={(event) => setDraft(event.currentTarget.value)}
                onkeydown={(event) => {
                  if (!isSendKey(event, touch.current)) return
                  event.preventDefault()
                  void send()
                }}
              />
              {#if activeTurns.length > 0 || room.routingMessageIds.length > 0}
                <Button
                  type="button"
                  variant="secondary"
                  size="icon"
                  class="shrink-0 rounded-full"
                  aria-label="返信を停止"
                  onclick={() => void stopAll()}
                >
                  <Square class="size-4" aria-hidden="true" strokeWidth={1.75} />
                </Button>
              {/if}
              <Button
                type="submit"
                size="icon"
                class="shrink-0 rounded-full"
                aria-label="送信"
                disabled={!canSend}
                onmousedown={(event) => event.preventDefault()}
              >
                <ArrowUp aria-hidden="true" />
              </Button>
            </form>
          </div>
        {/if}
      </div>
    </div>

    <WorkPanel
      {prose}
      selectedFile={fileDetailOpen ? selectedFile : undefined}
      {files}
      bind:startFiles
      onscheduled={() => {
        panel = 'work'
        detailsOpen = !desktop.current
      }}
      onselectfile={openFileFrom}
      {workspaceId}
      {room}
      {agents}
      {works}
      onworksrefresh={() => worksQuery.refresh()}
      actionRequests={workRequests}
      listReady={worksQuery.current !== undefined}
      ondetailback={() => {
        if (!desktop.current) detailsOpen = false
      }}
      bind:startRequest
      layout={details}
    />
  </div>
</main>

{#if selectedFileId !== undefined}
  {#key selectedFileId}
    <WorkspaceFilePreview
      {workspaceId}
      file={selectedFile}
      active={fileDetailOpen}
      narrow={narrowViewer.current}
      bind:expanded={expandedFile}
      failed={selectedFileQuery?.error !== undefined}
      disabled={workspace?.status !== 'active'}
      onclose={closeFile}
      onretry={() => void selectedFileQuery?.refresh().catch(() => undefined)}
      onrequest={requestWorkForFile}
    />
  {/key}
{/if}

{#snippet workLoadError()}
  {#if worksQuery.error && worksQuery.current === undefined}
    <div class="flex items-center gap-2 text-sm" role="alert">
      作業と確認待ちの項目を読み込めませんでした
      <Button
        size="sm"
        variant="secondary"
        onclick={() => void worksQuery.refresh().catch(() => undefined)}
      >
        再読み込み
      </Button>
    </div>
  {/if}
{/snippet}

{#snippet details(content: Snippet, requesting: boolean)}
  <Drawer.Panel
    bind:open={() => detailsOpen && !editOpen && !memoryOpen && !requesting, setDetailsOpen}
    label="メンバーと詳細"
  >
    {#snippet children(_, close)}
      {#if workspace}
        <WorkspaceMembers
          {workspace}
          {agents}
          {mainAgentId}
          {saving}
          {close}
          pendingWorkCount={waiting.length}
          onedit={openEdit}
          onmemory={() => (memoryOpen = true)}
          onarchive={() => void toggleArchive()}
          onadd={(id) => void addMember(id)}
          onremove={removeMember}
          onparticipation={saveParticipation}
          {onagentchanged}
          bind:tab={() => (requesting ? 'work' : panel), changePanel}
        >
          <Tabs.Content value="files">
            <FilePanel
              {workspaceId}
              {files}
              {agents}
              members={workspace.members}
              listState={
                filesQuery.error !== undefined
                  ? 'failed'
                  : filesQuery.current === undefined
                    ? 'loading'
                    : 'ready'
              }
              onrefresh={() => filesQuery.refresh()}
              onselect={openFileFrom}
              hasMore={filesPage.length >= 50}
              onloadmore={loadMoreFiles}
              disabled={workspace.status !== 'active'}
            />
          </Tabs.Content>
          <Tabs.Content value="work" bind:ref={workPanel}>
            {#if !workDetailOpen}{@render workLoadError()}{/if}
            {@render content()}
          </Tabs.Content>
        </WorkspaceMembers>
      {:else}
        <div class="p-4">
          <ConversationLoading label="メンバーと詳細を読み込んでいます" onretry={onreload} />
        </div>
      {/if}
    {/snippet}
  </Drawer.Panel>
{/snippet}

{#if workspace}
  <Dialog.Root bind:open={memoryOpen}>
    <Dialog.Content>
      <Dialog.Header>
        <Dialog.Title tabindex={-1} autofocus>ワークスペースの記憶</Dialog.Title>
      </Dialog.Header>
      <WorkspaceMemories
        {workspaceId}
        members={workspace.members}
        {activeMembers}
        open={memoryOpen}
        disabled={archived}
      />
    </Dialog.Content>
  </Dialog.Root>

  <Dialog.Root bind:open={editOpen}>
    <Dialog.Content>
      <Dialog.Header>
        <Dialog.Title>ワークスペースを編集</Dialog.Title>
      </Dialog.Header>
      <form
        class="flex flex-col gap-4"
        onsubmit={(event) => {
          event.preventDefault()
          void saveEdit()
        }}
      >
        <Field.Root>
          <Field.Label>名前</Field.Label>
          <Input bind:value={editName} maxlength={100} required />
        </Field.Root>
        <Field.Root invalid={editIssue !== undefined}>
          <Field.Label>指示（任意）</Field.Label>
          <Textarea bind:value={editInstructions} rows={5} class="min-h-24" />
          <Field.Error message={editIssue} />
        </Field.Root>
        <Dialog.Footer>
          <Dialog.Close variant="secondary">キャンセル</Dialog.Close>
          <Button
            type="submit"
            disabled={saving || editName.trim().length === 0 || editIssue !== undefined}
          >
            保存
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>
{/if}
