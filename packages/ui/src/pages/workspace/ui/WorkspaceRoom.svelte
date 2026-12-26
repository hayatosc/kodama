<script lang="ts">
  import { goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import Archive from '@lucide/svelte/icons/archive'
  import ArchiveRestore from '@lucide/svelte/icons/archive-restore'
  import ArrowLeft from '@lucide/svelte/icons/arrow-left'
  import ClipboardList from '@lucide/svelte/icons/clipboard-list'
  import ClipboardPlus from '@lucide/svelte/icons/clipboard-plus'
  import Info from '@lucide/svelte/icons/info'
  import Pencil from '@lucide/svelte/icons/pencil'
  import Plus from '@lucide/svelte/icons/plus'
  import Reply from '@lucide/svelte/icons/reply'
  import Send from '@lucide/svelte/icons/send'
  import Square from '@lucide/svelte/icons/square'
  import Trash2 from '@lucide/svelte/icons/trash-2'
  import UsersRound from '@lucide/svelte/icons/users-round'
  import X from '@lucide/svelte/icons/x'
  import { isHttpError } from '@sveltejs/kit'
  import { tick, untrack } from 'svelte'
  import { on } from 'svelte/events'
  import { MediaQuery, SvelteMap, SvelteSet } from 'svelte/reactivity'
  import { AgentAvatar, agentIdentity, isListed } from '#entities/agent/index.js'
  import { loadStreamdown, Message } from '#entities/message/index.js'
  import { formatFailureReason, reasonOf } from '#shared/api/failure.js'
  import { useMount, watch } from '#shared/lib/effects/index.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import * as Drawer from '#shared/ui/drawer/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { Textarea } from '#shared/ui/textarea/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import {
    archiveWorkspace,
    changeWorkspaceMembers,
    loadWorkspaceMemories,
    mutateWorkspaceMemory,
    openWorkspaceMemorySource,
    restoreWorkspace,
    retryWorkspaceTurn,
    sendWorkspaceMessage,
    setWorkspaceMemberParticipation,
    stopWorkspace,
    updateWorkspace,
    workspaceFiles,
    workspaceFile,
    workspaceMemories,
    workspaceWorks,
  } from '../api/workspace.remote.js'
  import {
    memberActive,
    recipientProblem,
    repeatsPendingSend,
    singleMemberReplacementNeeded,
    type PendingSend,
  } from '../model/member-selection.js'
  import { createMemoryListEpoch, memoryMoveTargets } from '../model/memory-panel.js'
  import { fileRequestSource } from '../model/work-request.js'
  import FilePanel from './FilePanel.svelte'
  import WorkFileLinks from './WorkFileLinks.svelte'
  import WorkPanel from './WorkPanel.svelte'
  import type { createWorkspaceRoomState } from '../model/room-state.svelte.js'
  import type { WORKSPACE_MENTION_LIMIT as WorkspaceMentionLimit } from '@kodama/agents/protocol'
  import type {
    AgentSummary,
    WorkspaceMemberView,
    WorkspaceFileView,
    WorkspaceMemoryView,
    WorkspaceWorkSummary,
  } from '@kodama/agents/protocol'
  import type { Attachment } from 'svelte/attachments'

  const WORKSPACE_MENTION_LIMIT = 10 satisfies typeof WorkspaceMentionLimit

  let {
    workspaceId,
    refreshAgents,
    room,
    agents,
    mainAgentId,
    onback,
    onupdated,
  }: {
    workspaceId: string
    refreshAgents?: () => Promise<AgentSummary[]>
    room: ReturnType<typeof createWorkspaceRoomState>
    agents: readonly AgentSummary[]
    mainAgentId?: string
    onback?: () => void
    onupdated?: () => void
  } = $props()

  const phone = new MediaQuery('(width < 64rem)', false)
  const desktop = new MediaQuery('(width >= 80rem)', false)
  const worksQuery = $derived(workspaceWorks({ workspaceId }))
  let filesBefore = $state<string | undefined>()
  let olderFiles = $state<WorkspaceFileView[]>([])
  const filesQuery = $derived(
    workspaceFiles(
      filesBefore === undefined ? { workspaceId } : { workspaceId, before: filesBefore },
    ),
  )
  const workDetailOpen = $derived((page.url.searchParams.get('work') ?? '') !== '')
  const fileDetailOpen = $derived((page.url.searchParams.get('file') ?? '') !== '')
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
  let startRequest = $state<string | undefined>()
  let startFiles = $state<string[]>([])
  const selectedFileId = $derived(
    fileDetailOpen ? (page.url.searchParams.get('file') ?? undefined) : undefined,
  )
  const selectedFileQuery = $derived(
    selectedFileId === undefined
      ? undefined
      : workspaceFile({ workspaceId, fileId: selectedFileId }),
  )
  const selectedFile = $derived(
    selectedFileQuery?.error !== undefined
      ? undefined
      : (selectedFileQuery?.current ?? files.find((file) => file.fileId === selectedFileId)),
  )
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
    () => page.url.searchParams.get('work'),
    (workId) => {
      if (workId !== null && workId !== '') {
        if (!desktop.current) queueMicrotask(() => (detailsOpen = true))
        return
      }
      queueMicrotask(() => (detailsOpen = false))
    },
  )
  watch(
    () => page.url.searchParams.get('file'),
    (fileId) => {
      if (fileId !== null && fileId !== '' && !desktop.current) {
        queueMicrotask(() => (detailsOpen = true))
      }
    },
  )
  function openFileFrom(file: WorkspaceFileView): void {
    void goto(
      resolve(`/(workspace)/workspaces/[workspaceId]?file=${encodeURIComponent(file.fileId)}`, {
        workspaceId,
      }),
      { reset: false },
    )
  }
  function closeFile(file: WorkspaceFileView): void {
    if (!desktop.current) detailsOpen = false
    const reportMessageId =
      file.sourceKind === 'work'
        ? (room.messages.find((message) => message.workId === file.sourceWorkId)?.messageId ??
          works.find((work) => work.workId === file.sourceWorkId)?.reportMessageId)
        : undefined
    const targetMessageId = reportMessageId ?? file.sourceMessageId
    if (targetMessageId !== undefined) {
      void goto(
        resolve(
          `/(workspace)/workspaces/[workspaceId]?message=${encodeURIComponent(targetMessageId)}`,
          { workspaceId },
        ),
        { reset: false },
      )
    } else if (fileDetailOpen) {
      void goto(resolve('/(workspace)/workspaces/[workspaceId]', { workspaceId }), { reset: false })
    }
  }
  function requestWorkForFile(file: WorkspaceFileView): void {
    requestWorkForFileWithFallback(file)
  }
  function setDetailsOpen(next: boolean): void {
    const wasOpen = detailsOpen
    detailsOpen = next
    if (!next && wasOpen && !desktop.current && (page.url.searchParams.get('work') ?? '') !== '') {
      void goto(resolve('/(workspace)/workspaces/[workspaceId]', { workspaceId }), {
        reset: false,
      })
    }
  }
  function workStatusLabel(status: WorkspaceWorkSummary['status']): string {
    const labels: Record<WorkspaceWorkSummary['status'], string> = {
      queued: '待機中',
      running: '進行中',
      waiting_input: '質問あり',
      waiting_approval: '承認待ち',
      paused: '一時停止',
      completed: '完了',
      failed: '失敗',
      cancelled: '中止',
    }
    return labels[status]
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
  function requestWorkFrom(messageId: string): void {
    startFiles = []
    startRequest = messageId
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
  function requestWorkForFileWithFallback(file: WorkspaceFileView): void {
    startFiles = [file.fileId]
    startRequest = fileRequestSource(file, room.messages)
    if (!desktop.current) detailsOpen = true
  }
  const targetMessageId = $derived(page.url.searchParams.get('message') || undefined)

  let deepLinkLoading = false
  let scrolledTarget: string | undefined
  let followGeneration = 0

  async function followMessageLink(): Promise<void> {
    const target = targetMessageId
    if (target === undefined) {
      followGeneration += 1
      scrolledTarget = undefined
      followingLatest = true
      return
    }
    if (deepLinkLoading || room.workspace === undefined || scrolledTarget === target) return
    const generation = ++followGeneration
    deepLinkLoading = true
    followingLatest = false
    try {
      while (!messages.some((message) => message.messageId === target)) {
        const before = messages.length
        await room.loadOlder()
        if (generation !== followGeneration) return
        if (messages.length === before) break
        if (targetMessageId !== target) return
      }
      if (
        generation !== followGeneration ||
        targetMessageId !== target ||
        !messages.some((message) => message.messageId === target)
      )
        return
      scrolledTarget = target
      await tick()
      if (generation !== followGeneration || targetMessageId !== target) return
      const element = document.querySelector(`[data-message-id="${CSS.escape(target)}"]`)
      element?.scrollIntoView({ block: 'center' })
      await tick()
      if (
        generation === followGeneration &&
        targetMessageId === target &&
        scroller !== undefined &&
        scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 1
      ) {
        followingLatest = true
        scroller.scrollTop = scroller.scrollHeight
      }
    } catch {
      scrolledTarget = target
    } finally {
      deepLinkLoading = false
      if (targetMessageId !== target) void followMessageLink()
      else if (
        generation === followGeneration &&
        scrolledTarget !== target &&
        !messages.some((message) => message.messageId === target)
      ) {
        scrolledTarget = target
      }
    }
  }

  watch(
    () => ({
      target: targetMessageId,
      loaded: room.loaded,
      workspaceId: room.workspace?.workspaceId,
    }),
    (next) => {
      if (next.workspaceId !== workspaceId) {
        queueMicrotask(() => {
          scrolledTarget = undefined
          void followMessageLink()
        })
        return
      }
      if (next.target !== scrolledTarget) {
        queueMicrotask(() => void followMessageLink())
      }
    },
  )
  const workspace = $derived(room.workspace)
  const messages = $derived(room.messages)
  const highlightedMessageId = $derived(
    targetMessageId !== undefined &&
      messages.some((message) => message.messageId === targetMessageId)
      ? targetMessageId
      : undefined,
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
  const memoriesQuery = $derived(workspaceMemories({ workspaceId }))
  const memoryList = $derived(memoriesQuery.current?.memories ?? [])
  const memoryScopeOptions = $derived([
    ...new Map(
      [
        `workspace:${workspaceId}`,
        ...activeMembers.map((member) => `agent:${member.agentId}`),
        ...(memoriesQuery.current?.sharedScopes ?? []),
      ].map((scope) => [scope, scope]),
    ).keys(),
  ])
  let memoryOpen = $state(false)
  let editingMemory = $state<string | undefined>(undefined)
  let editMemoryContent = $state('')
  const MEMORY_CONTENT_LIMIT = 2_000
  const memoryTooLong = $derived(editMemoryContent.trim().length > MEMORY_CONTENT_LIMIT)
  let editMemoryScope = $state('')
  let memorySaving = $state(false)
  let memoryMore = $state<WorkspaceMemoryView[]>([])
  let memoryNext = $state<string | undefined>(undefined)
  let memoryLoadingMore = $state(false)
  let memoryError = $state<string | undefined>(undefined)
  let sourceOpen = $state<string | undefined>(undefined)
  let sourceLoading = $state(false)
  let sourceQuote = $state<string | undefined>(undefined)
  let sourceConversationName = $state<string | undefined>(undefined)
  let sourceError = $state<string | undefined>(undefined)
  const unavailableSources = new SvelteSet<string>()
  let sourceRequest = 0
  let confirmDeleteMemory = $state<string | undefined>(undefined)
  const memoryDisplay = $derived([...memoryList, ...memoryMore])
  const memoryBusy = $derived(memorySaving || memoryLoadingMore)
  const memoryEpoch = createMemoryListEpoch()

  function resetMemoryDialog(): void {
    sourceRequest += 1
    sourceOpen = undefined
    sourceQuote = undefined
    sourceConversationName = undefined
    sourceError = undefined
    sourceLoading = false
    editingMemory = undefined
    confirmDeleteMemory = undefined
  }

  watch(
    () => memoryOpen,
    (open) => {
      if (!open) queueMicrotask(() => resetMemoryDialog())
    },
  )

  watch(
    () => archived,
    (value) => {
      if (value) queueMicrotask(() => (memoryOpen = false))
    },
  )

  function memoryScopeLabel(memory: WorkspaceMemoryView): string {
    if (memory.scopeKind === 'workspace') return 'このルーム'
    if (memory.scopeKind === 'shared') return `共有: ${memory.scope.slice('shared:'.length)}`
    const member = memberMap.get(memory.scope.slice('agent:'.length))
    return `メンバー: ${member?.displayName ?? '不明なメンバー'}`
  }

  function memoryScopeOptionLabel(scope: string): string {
    if (scope.startsWith('workspace:')) return 'このルーム'
    if (scope.startsWith('shared:')) return `共有: ${scope.slice('shared:'.length)}`
    const member = memberMap.get(scope.slice('agent:'.length))
    return `メンバー: ${member?.displayName ?? '不明なメンバー'}`
  }

  function memoryKindLabel(kind: WorkspaceMemoryView['kind']): string {
    if (kind === 'instruction') return '方針'
    if (kind === 'fact') return '事実'
    if (kind === 'event') return '出来事'
    return 'タスク'
  }

  function memorySourceLabel(memory: WorkspaceMemoryView): string {
    if (!memory.source.available) return '出典は現在利用できません'
    if (memory.source.kind === 'agent') {
      const owner = memberMap.get(memory.source.id)?.displayName ?? '元メンバー'
      return `出典・${owner} とのDM`
    }
    const actor =
      memory.source.actorKind === 'operator'
        ? 'オペレーター'
        : memory.source.actorAgentId === undefined || memory.source.actorAgentId === null
          ? ''
          : (memberMap.get(memory.source.actorAgentId)?.displayName ?? 'メンバー')
    const via = actor.length > 0 ? `・${actor}の発言` : ''
    const mentions =
      memory.source.mentions && memory.source.mentions.length > 0
        ? `・宛先 ${memory.source.mentions.map((id) => memberMap.get(id)?.displayName ?? '元メンバー').join(', ')}`
        : ''
    return `出典${via}${mentions}`
  }

  function moveTargetPreview(memory: WorkspaceMemoryView): string {
    if (editMemoryScope === memory.scope) return ''
    if (editMemoryScope.startsWith('workspace:'))
      return 'このルームのオペレーターと全メンバーが利用できます。'
    if (editMemoryScope.startsWith('shared:'))
      return `共有スペース「${editMemoryScope.slice('shared:'.length)}」を利用するメンバーが利用できます。`
    const member = memberMap.get(editMemoryScope.slice('agent:'.length))
    if (member === undefined) return '利用できるメンバーを確認できません。'
    return `${member.displayName} が他のルームやDMでも使えるようになります。`
  }

  async function openMemoryPanel(): Promise<void> {
    memoryEpoch.invalidate()
    memoryLoadingMore = false
    resetMemoryDialog()
    memoryOpen = true
    memoryMore = []
    memoryNext = undefined
    memoryError = undefined
    try {
      await memoriesQuery.refresh()
      memoryNext = memoriesQuery.current?.nextBefore
    } catch (error) {
      memoryError = formatFailureReason(error)
    }
  }

  async function refreshMemoryList(): Promise<void> {
    memoryEpoch.invalidate()
    memoryLoadingMore = false
    await memoriesQuery.refresh()
    memoryMore = []
    memoryNext = memoriesQuery.current?.nextBefore
  }

  async function loadMoreMemories(): Promise<void> {
    if (memoryLoadingMore || memoryNext === undefined) return
    const token = memoryEpoch.begin()
    memoryLoadingMore = true
    memoryError = undefined
    try {
      const page = await loadWorkspaceMemories({ workspaceId, before: memoryNext })
      if (!memoryEpoch.current(token)) return
      memoryMore = [...memoryMore, ...page.memories]
      memoryNext = page.nextBefore
    } catch (error) {
      if (!memoryEpoch.current(token)) return
      memoryError = formatFailureReason(error)
    } finally {
      if (memoryEpoch.current(token)) memoryLoadingMore = false
    }
  }

  async function openMemorySource(memory: WorkspaceMemoryView): Promise<void> {
    const request = ++sourceRequest
    if (sourceOpen === memory.memoryId) {
      sourceOpen = undefined
      sourceQuote = undefined
      sourceConversationName = undefined
      sourceError = undefined
      sourceLoading = false
      return
    }
    sourceOpen = memory.memoryId
    sourceQuote = undefined
    sourceConversationName = undefined
    sourceError = undefined
    sourceLoading = true
    try {
      const result = await openWorkspaceMemorySource({ workspaceId, memoryId: memory.memoryId })
      if (sourceRequest !== request || sourceOpen !== memory.memoryId) return
      if (result.available && result.quote !== undefined) {
        sourceQuote = result.quote
        sourceConversationName = result.conversationName
      } else {
        unavailableSources.add(memory.memoryId)
        sourceOpen = undefined
        sourceQuote = undefined
      }
    } catch (error) {
      if (sourceRequest !== request || sourceOpen !== memory.memoryId) return
      sourceError = formatFailureReason(error)
    } finally {
      if (sourceRequest === request && sourceOpen === memory.memoryId) sourceLoading = false
    }
  }

  function startMemoryEdit(memory: WorkspaceMemoryView): void {
    editingMemory = memory.memoryId
    editMemoryContent = memory.content
    editMemoryScope = memory.scope
  }

  async function saveMemoryEdit(memory: WorkspaceMemoryView): Promise<void> {
    if (memorySaving) return
    const content = editMemoryContent.trim()
    if (content.length === 0 || memoryTooLong) return
    memorySaving = true
    try {
      const action = editMemoryScope === memory.scope ? 'correct' : 'move'
      const result = await mutateWorkspaceMemory({
        workspaceId,
        requestId: crypto.randomUUID(),
        action,
        memoryId: memory.memoryId,
        revision: memory.revision,
        content,
        ...(action === 'move' ? { scope: editMemoryScope } : {}),
      })
      if (result.status !== 'applied') {
        toast('メモリを更新できませんでした', {
          description:
            result.reason === 'source_unavailable'
              ? '出典が現在利用できないため更新できませんでした。'
              : '別の更新と競合しました。最新の内容を確認してください。',
          variant: 'destructive',
        })
        await refreshMemoryList()
        return
      }
      toast('メモリを更新しました')
      editingMemory = undefined
      await refreshMemoryList()
    } catch (error) {
      toast('メモリを更新できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    } finally {
      memorySaving = false
    }
  }

  async function deleteMemory(memory: WorkspaceMemoryView): Promise<void> {
    if (memorySaving) return
    if (confirmDeleteMemory !== memory.memoryId) {
      confirmDeleteMemory = memory.memoryId
      return
    }
    confirmDeleteMemory = undefined
    memorySaving = true
    try {
      const result = await mutateWorkspaceMemory({
        workspaceId,
        requestId: crypto.randomUUID(),
        action: 'delete',
        memoryId: memory.memoryId,
        revision: memory.revision,
      })
      if (result.status !== 'applied') {
        toast('メモリを削除できませんでした', {
          description: '別の更新と競合しました。最新の内容を確認してください。',
          variant: 'destructive',
        })
        await refreshMemoryList()
        return
      }
      toast('メモリを削除しました')
      await refreshMemoryList()
    } catch (error) {
      toast('メモリを削除できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    } finally {
      memorySaving = false
    }
  }

  const draft = $derived(room.draft(workspaceId))
  let sending = $state(false)
  // Leaving the room ends a waiting send: the kept draft may be sent from a later visit.
  let left = false
  useMount(() => () => {
    left = true
  })
  let pickerOpen = $state(false)
  let everyoneEpoch = $state<number | null>(null)
  const everyone = $derived(everyoneEpoch === room.membershipEpoch && activeMembers.length > 1)
  let detailsOpen = $state(false)
  let editOpen = $state(false)
  let editBase = $state.raw({ name: '', instructions: '' })
  let editName = $state('')
  let editInstructions = $state('')
  let saving = $state(false)
  const pendingParticipation = new SvelteSet<string>()
  let scrollBox: HTMLDivElement | null = $state(null)
  let composerBox: HTMLTextAreaElement | null = $state(null)
  let scroller: HTMLElement | undefined
  let followingLatest = $state(untrack(() => targetMessageId === undefined))
  let Streamdown = $state.raw<Awaited<ReturnType<typeof loadStreamdown>> | 'failed'>()
  let loadingFormatting = false
  const hasAgentProse = $derived(
    messages.some((message) => message.actor.kind === 'agent') ||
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
  let pageVisible = $state(
    typeof document !== 'undefined' && document.visibilityState === 'visible',
  )

  useMount(() => {
    const update = () => {
      pageVisible = document.visibilityState === 'visible'
    }
    return on(document, 'visibilitychange', update)
  })

  const pendingDeepLink = () => targetMessageId !== undefined && scrolledTarget !== targetMessageId
  const followLatest: Attachment<HTMLElement> = (content) => {
    const viewport = content.parentElement
    if (!viewport) return
    scroller = viewport
    let followedTop = 0
    const updatePosition = () => {
      if (!followingLatest || pendingDeepLink()) return
      viewport.scrollTop = viewport.scrollHeight
      followedTop = viewport.scrollTop
    }
    const onscroll = () => {
      if (pendingDeepLink()) return
      if (followingLatest && viewport.scrollTop === followedTop) return
      followingLatest = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1
    }
    const observer = new ResizeObserver(updatePosition)
    observer.observe(content)
    observer.observe(viewport)
    const stopScroll = on(viewport, 'scroll', onscroll)
    updatePosition()
    return () => {
      if (scroller === viewport) scroller = undefined
      stopScroll()
      observer.disconnect()
    }
  }

  function jumpToLatest(): void {
    followGeneration += 1
    if (targetMessageId !== undefined) scrolledTarget = targetMessageId
    const viewport = scroller
    if (!viewport) return
    viewport.scrollTop = viewport.scrollHeight
    followingLatest = true
  }

  watch(
    () =>
      `${room.loaded}:${workspace?.lastMessageSeq ?? 0}:${room.readPosition}:${followingLatest}:${pageVisible}`,
    () => {
      if (!room.loaded || workspace === undefined || !followingLatest || !pageVisible) return
      if (workspace.lastMessageSeq > room.readPosition) void room.markRead(workspace.lastMessageSeq)
    },
  )

  watch(
    () => pageVisible,
    (visible) => {
      if (!visible || !room.loaded || workspace === undefined) return
      room.retryBlockedRead()
      if (!followingLatest) return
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

  function snippet(text: string): string {
    return text.length > 48 ? `${text.slice(0, 48)}…` : text
  }

  function mentionNames(agentIds: readonly string[]): string {
    return agentIds.map((agentId) => `@${agentLook(agentId).member.displayName}`).join(' ')
  }

  function setDraft(value: string): void {
    room.setDraft(workspaceId, value)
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

  async function send(forcedMention?: string): Promise<void> {
    const id = workspaceId
    if (sending || archived || room.workspaceId !== id) return
    const content = draft.trim()
    if (content.length === 0) return
    const draftBefore = room.draft(id)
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
    const membershipBefore = room.membershipEpoch
    const pendingQueues = room.participationSaves(id)
    const needsRegistry =
      sendEveryone || mentions.length > 0 || replyAgentId !== undefined || choiceRequired
    sending = true
    try {
      if (
        pending !== undefined &&
        repeatsPendingSend(pending, {
          content,
          everyone: sendEveryone,
          selection,
          picked,
          replyToMessageId,
        })
      ) {
        await deliver(id, pending, composer)
        return
      }
      if (!needsRegistry) await Promise.allSettled(pendingQueues)
      if (left || room.workspaceId !== id) return
      if (needsRegistry) {
        let latestAgents: readonly AgentSummary[]
        try {
          latestAgents = refreshAgents === undefined ? agents : await refreshAgents()
        } catch {
          toast('メッセージを送信できません', {
            description:
              'メンバーの状態を確認できませんでした。時間をおいてもう一度お試しください。',
            variant: 'destructive',
          })
          return
        }
        if (left || room.workspaceId !== id) return
        if (sendEveryone && room.membershipEpoch !== membershipBefore) {
          everyoneEpoch = null
          toast('メッセージを送信できません', {
            description:
              '確認中にメンバーが変更されました。宛先を確認してからもう一度送信してください。',
            variant: 'destructive',
          })
          return
        }
        const problem = recipientProblem(
          mentions,
          replyAgentId,
          latestAgents,
          room.workspace?.members ?? [],
          choiceRequired,
        )
        if (problem === 'picker') {
          pickerOpen = true
          return
        }
        if (problem !== undefined) {
          toast('メッセージを送信できません', {
            description:
              problem === 'mention'
                ? '宛先のメンバーは現在利用できないため送信できません。宛先を確認してから送信してください。'
                : problem === 'reply'
                  ? '返信先のメンバーは現在利用できないため送信できません。返信先を解除するか、別の宛先を選んでください。'
                  : '返信できるメンバーがいません。メンバーの一時停止を解除するか、メンバーを追加してください。',
            variant: 'destructive',
          })
          return
        }
      }
      const request: PendingSend = {
        requestId: crypto.randomUUID(),
        content,
        mentions,
        everyone: sendEveryone,
        selection,
        ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
      }
      room.setPendingSend(id, request)
      await deliver(id, request, composer)
    } finally {
      sending = false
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
    const { requestId, content, mentions, everyone: sendEveryone, replyToMessageId } = request
    const { draftBefore, mentionsBefore, everyoneBefore } = composer
    const routeEpoch = room.snapshotEpoch
    pickerOpen = false
    try {
      const result = await sendWorkspaceMessage({
        workspaceId: id,
        requestId,
        content,
        ...(mentions.length > 0 ? { mentions } : {}),
        ...(sendEveryone ? { everyone: true } : {}),
        ...(replyToMessageId !== undefined ? { replyToMessageId } : {}),
      })
      const ownsRequest = room.pendingSend(id)?.requestId === requestId
      room.clearPendingSend(id, requestId)
      room.applyEvent({ type: 'message', workspaceId: id, message: result.message })
      for (const turn of result.turns) room.applyEvent({ type: 'turn', workspaceId: id, turn })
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
      if (!ownsRequest) return
      if (room.draft(id) === draftBefore) room.setDraft(id, '')
      if (everyoneEpoch === everyoneBefore) everyoneEpoch = null
      pickerOpen = false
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
    } catch (error) {
      // The service looks up the request before it checks anything else, so a refusal means the
      // message was never saved and the next attempt may choose recipients again.
      if (isHttpError(error, 400)) room.clearPendingSend(id, requestId)
      if (reasonOf(error).includes('workspace_member_selection_required')) {
        pickerOpen = true
        return
      }
      toast('メッセージを送信できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    }
  }

  async function stopTurn(turnId: string): Promise<void> {
    const id = workspaceId
    try {
      const stopped = await stopWorkspace({ workspaceId: id, turnId })
      for (const turn of stopped.turns) room.applyEvent({ type: 'turn', workspaceId: id, turn })
      for (const messageId of stopped.cancelledRouteMessageIds ?? []) {
        room.applyEvent({ type: 'route', workspaceId: id, messageId, active: false })
      }
    } catch (error) {
      toast('返信を停止できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    }
  }

  async function stopAll(): Promise<void> {
    const id = workspaceId
    try {
      const stopped = await stopWorkspace({ workspaceId: id })
      for (const turn of stopped.turns) room.applyEvent({ type: 'turn', workspaceId: id, turn })
      for (const messageId of stopped.cancelledRouteMessageIds ?? []) {
        room.applyEvent({ type: 'route', workspaceId: id, messageId, active: false })
      }
    } catch (error) {
      toast('返信を停止できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    }
  }

  async function retry(turnId: string): Promise<void> {
    const id = workspaceId
    try {
      const result = await retryWorkspaceTurn({
        workspaceId: id,
        requestId: crypto.randomUUID(),
        turnId,
      })
      room.applyEvent({ type: 'turn', workspaceId: id, turn: result.turn })
    } catch (error) {
      toast('返信を再試行できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    }
  }

  function toggleMention(agentId: string): void {
    const current = room.mentions(workspaceId)
    const selected = current.includes(agentId)
    if (!selected && current.length >= WORKSPACE_MENTION_LIMIT) return
    if (!selected) {
      everyoneEpoch = null
    }
    room.toggleMention(workspaceId, agentId)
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
    if (workspace === undefined || saving) return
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
      const updated = await updateWorkspace({
        workspaceId: id,
        requestId: crypto.randomUUID(),
        ...change,
      })
      room.setWorkspace(updated)
      if (room.workspaceId === id) editOpen = false
      onupdated?.()
    } catch (error) {
      toast('Workspace を更新できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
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
      const updated = wasArchived
        ? await restoreWorkspace({ workspaceId: id, requestId: crypto.randomUUID() })
        : await archiveWorkspace({ workspaceId: id, requestId: crypto.randomUUID() })
      room.setWorkspace(updated)
      everyoneEpoch = null
      onupdated?.()
    } catch (error) {
      toast(
        wasArchived ? 'Workspace を復元できませんでした' : 'Workspace をアーカイブできませんでした',
        {
          description: formatFailureReason(error),
          variant: 'destructive',
        },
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
      const updated = await changeWorkspaceMembers({
        workspaceId: id,
        requestId: crypto.randomUUID(),
        memberIds,
        expectedMemberIds: workspace.members.map((member) => member.agentId),
      })
      room.setWorkspace(updated)
      onupdated?.()
    } catch (error) {
      toast('メンバーを変更できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    } finally {
      saving = false
    }
  }

  function participationHint(participation: WorkspaceMemberView['participation']): string {
    switch (participation) {
      case 'proactive':
        return '自発的に参加'
      case 'normal':
        return '標準'
      case 'quiet':
        return '関連する時のみ'
      case 'mentioned':
        return '指名時のみ返信'
    }
  }

  function saveParticipation(
    agentId: string,
    participation: 'proactive' | 'normal' | 'quiet' | 'mentioned',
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
      pendingParticipation.add(agentId)
      try {
        await setWorkspaceMemberParticipation({
          workspaceId: id,
          requestId: crypto.randomUUID(),
          agentId,
          participation,
        })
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
        toast('参加スタイルを変更できませんでした', {
          description: formatFailureReason(error),
          variant: 'destructive',
        })
      } finally {
        pendingParticipation.delete(agentId)
      }
    })
  }

  function removeMember(agentId: string): void {
    if (workspace === undefined) return
    const next = workspace.members.map((member) => member.agentId).filter((id) => id !== agentId)
    if (next.length === 0) return
    void saveMembers(next)
  }

  async function addMember(agentId: string): Promise<void> {
    const id = workspaceId
    const currentWorkspace = workspace
    if (currentWorkspace === undefined) return
    const beforeReplace = singleMemberReplacementNeeded(currentWorkspace.members, agents)
    let latestAgents: readonly AgentSummary[]
    try {
      latestAgents = refreshAgents === undefined ? agents : await refreshAgents()
    } catch {
      toast('メンバーを変更できませんでした', {
        description: 'メンバーの状態を確認できませんでした。時間をおいてもう一度お試しください。',
        variant: 'destructive',
      })
      return
    }
    if (room.workspaceId !== id || workspace === undefined) return
    const afterReplace = singleMemberReplacementNeeded(workspace.members, latestAgents)
    if (afterReplace !== beforeReplace) {
      toast('メンバーを変更できませんでした', {
        description: 'メンバーの状態が変わりました。内容を確認してからもう一度お試しください。',
        variant: 'destructive',
      })
      return
    }
    if (afterReplace) {
      await saveMembers([agentId])
      return
    }
    await saveMembers([...workspace.members.map((member) => member.agentId), agentId])
  }

  const replaceSingleMember = $derived(
    workspace === undefined ? false : singleMemberReplacementNeeded(workspace.members, agents),
  )

  const availableToAdd = $derived(
    agents.filter(
      (agent) =>
        agent.kind === 'working' &&
        agent.status === 'active' &&
        isListed(agent) &&
        !(workspace?.members.some((member) => member.agentId === agent.agentId) ?? false),
    ),
  )

  const replyTarget = $derived(room.replyTarget(workspaceId))
  const mentions = $derived(room.mentions(workspaceId))
  const canSend = $derived(draft.trim().length > 0 && !sending && !archived)
</script>

{#snippet prose(content: string, streaming = false)}
  {#if typeof Streamdown === 'function'}
    <Streamdown {content} {streaming} />
  {:else}
    <p class="whitespace-pre-wrap">{content}</p>
  {/if}
{/snippet}

{#snippet memberPanel(showWork: boolean)}
  {#if workspace !== undefined}
    <div class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4">
      <section class="flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <h2 class="text-xs font-normal text-muted-foreground">Workspace</h2>
          <div class="flex items-center gap-1">
            {#if !archived}
              <Button
                variant="ghost"
                size="icon-sm"
                class="rounded-full text-muted-foreground"
                aria-label="Workspace を編集"
                onclick={openEdit}
              >
                <Pencil class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
              </Button>
            {/if}
            <Button
              variant="ghost"
              size="icon-sm"
              class="rounded-full text-muted-foreground"
              aria-label={archived ? 'Workspace を復元' : 'Workspace をアーカイブ'}
              disabled={saving}
              onclick={() => void toggleArchive()}
            >
              {#if archived}
                <ArchiveRestore class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
              {:else}
                <Archive class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
              {/if}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              class="h-7 rounded-full px-2 text-xs text-muted-foreground"
              disabled={archived}
              onclick={() => void openMemoryPanel()}
            >
              メモリ
            </Button>
          </div>
        </div>
        {#if workspace.instructions.trim().length > 0}
          <p class="text-sm/6 whitespace-pre-wrap text-muted-foreground">
            {workspace.instructions}
          </p>
        {/if}
        {#if archived}
          <p class="text-sm text-muted-foreground">アーカイブ済みです。履歴は読めます。</p>
        {/if}
      </section>

      {#if showWork}
        {#if !workDetailOpen || selectedFileId !== undefined}
          <FilePanel
            {workspaceId}
            {files}
            {agents}
            members={workspace.members}
            selectedId={selectedFileId}
            {selectedFile}
            onrefresh={() => filesQuery.refresh()}
            onselect={openFileFrom}
            onclose={closeFile}
            onrequest={requestWorkForFile}
            hasMore={filesPage.length >= 50}
            onloadmore={loadMoreFiles}
            disabled={workspace.status !== 'active'}
            onmissing={() =>
              void goto(resolve('/(workspace)/workspaces/[workspaceId]', { workspaceId }), {
                reset: false,
              })
            }
          />
        {/if}

        <WorkPanel
          {workspaceId}
          {room}
          {agents}
          {works}
          {selectedFile}
          onworksrefresh={() => worksQuery.refresh()}
          ondetailback={() => {
            if (!desktop.current) detailsOpen = false
          }}
          bind:startRequest
          {files}
          bind:startFiles
          onselectfile={openFileFrom}
        />
      {/if}

      {#if !workDetailOpen && !fileDetailOpen}
        <section class="flex flex-col gap-2">
          <h2 class="text-xs font-normal text-muted-foreground">メンバー</h2>
          <ul class="flex flex-col gap-1">
            {#each workspace.members as member (member.agentId)}
              {const info = $derived(agentLook(member.agentId))}
              <li class="flex items-start gap-2.5 rounded-lg px-1 py-1.5">
                <AgentAvatar {...info.look} size={32} badge={false} />
                <div class="flex min-w-0 flex-1 flex-col gap-1">
                  <div class="flex items-center gap-1">
                    <span class="min-w-0 flex-1 truncate text-sm font-semibold">
                      {member.displayName}
                    </span>
                    {#if workspace.members.length > 1 && !archived}
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        class="shrink-0 rounded-full text-muted-foreground"
                        aria-label={`${member.displayName} を外す`}
                        disabled={saving}
                        onclick={() => removeMember(member.agentId)}
                      >
                        <X class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
                      </Button>
                    {/if}
                  </div>
                  {#if member.status === 'active'}
                    <select
                      class="h-7 w-full rounded-md border bg-background px-1.5 text-xs text-muted-foreground disabled:opacity-50"
                      aria-label={`${member.displayName} の参加スタイル`}
                      value={member.participation}
                      disabled={saving || archived}
                      onchange={(event) =>
                        void saveParticipation(
                          member.agentId,
                          event.currentTarget.value as
                            | 'proactive'
                            | 'normal'
                            | 'quiet'
                            | 'mentioned',
                        )
                      }
                    >
                      <option value="proactive">積極的</option>
                      <option value="normal">通常</option>
                      <option value="quiet">控えめ</option>
                      <option value="mentioned">指名時のみ</option>
                    </select>
                    <span class="text-xs text-muted-foreground">
                      {participationHint(member.participation)}
                    </span>
                  {:else}
                    <span class="block text-xs text-muted-foreground">
                      {member.status === 'paused' ? '一時停止中' : '利用不可'}
                    </span>
                  {/if}
                </div>
              </li>
            {/each}
          </ul>
          {#if !archived && availableToAdd.length > 0}
            <div class="flex flex-col gap-1 pt-1">
              <p class="px-1 text-xs text-muted-foreground">
                {replaceSingleMember ? '置き換え' : '追加'}
              </p>
              {#each availableToAdd as agent (agent.agentId)}
                {const look = $derived(
                  agentIdentity(
                    agent.agentId,
                    { kind: agent.kind, main: agent.agentId === mainAgentId },
                    agent.avatar,
                  ),
                )}
                <button
                  type="button"
                  class="flex items-center gap-2.5 rounded-lg px-1 py-1.5 text-start hover:bg-accent"
                  disabled={saving}
                  onclick={() => void addMember(agent.agentId)}
                >
                  <AgentAvatar {...look} size={32} badge={false} />
                  <span class="min-w-0 flex-1 truncate text-sm">{agent.displayName}</span>
                  <Plus
                    class="size-3.5 text-muted-foreground"
                    aria-hidden="true"
                    strokeWidth={1.75}
                  />
                </button>
              {/each}
            </div>
          {/if}
        </section>
      {/if}
    </div>
  {/if}
{/snippet}

<div class="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
  <header class="flex shrink-0 items-center gap-2 border-b px-4 py-2 sm:px-6">
    {#if onback && phone.current}
      <Button
        variant="ghost"
        size="icon-sm"
        class="rounded-full"
        aria-label="一覧に戻る"
        onclick={onback}
      >
        <ArrowLeft aria-hidden="true" strokeWidth={1.75} />
      </Button>
    {/if}
    <div class="flex min-w-0 flex-1 items-baseline gap-2">
      <h1 class="min-w-0 truncate text-lg/6 font-semibold tracking-tight">
        {workspace?.name ?? 'Workspace'}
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
      class="rounded-full xl:hidden"
      aria-label="メンバーと詳細"
      aria-haspopup="dialog"
      onclick={() => (detailsOpen = true)}
    >
      <Info aria-hidden="true" strokeWidth={1.75} />
    </Button>
  </header>

  <div class="flex min-h-0 flex-1">
    <div class="flex min-w-0 flex-1 flex-col">
      <div class="relative flex min-h-0 flex-1 flex-col">
        <div bind:this={scrollBox} class="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
          <div {@attach followLatest} class="flex min-h-full flex-col gap-4">
            {#if !room.loaded}
              <p class="py-10 text-center text-sm text-muted-foreground">読み込み中…</p>
            {:else if messages.length === 0}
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
                    class="rounded-full"
                    disabled={room.loadingOlder}
                    onclick={() => void room.loadOlder()}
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
                    class={cn(
                      'flex flex-col gap-2',
                      highlightedMessageId === message.messageId &&
                        'rounded-2xl ring-2 ring-primary/40',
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
                        <p class="max-w-3/4 truncate text-xs text-muted-foreground">
                          返信先: {authorName(target.messageId)} — {snippet(target.content)}
                        </p>
                      {/if}
                      {#if message.actor.kind === 'operator'}
                        {#if message.everyone}
                          <p class="max-w-3/4 truncate text-xs text-muted-foreground">宛先: 全員</p>
                        {:else if message.mentions.length > 0}
                          <p class="max-w-3/4 truncate text-xs text-muted-foreground">
                            宛先: {mentionNames(message.mentions)}
                          </p>
                        {/if}
                        <div class="flex items-end gap-1">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            class="rounded-full text-muted-foreground opacity-70 group-hover:opacity-100"
                            aria-label="このメッセージに返信"
                            onclick={() => replyTo(message)}
                          >
                            <Reply class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            class="rounded-full text-muted-foreground opacity-70 group-hover:opacity-100"
                            aria-label="このメッセージで作業を依頼"
                            title="このメッセージで作業を依頼"
                            disabled={archived}
                            onclick={() => requestWorkFrom(message.messageId)}
                          >
                            <ClipboardPlus class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
                          </Button>
                          <Message role="user" class="ms-0">{message.content}</Message>
                        </div>
                      {:else if message.actor.kind === 'agent'}
                        {const info = $derived(agentLook(message.actor.agentId))}
                        <div class="flex items-start gap-1">
                          <Message
                            role="peer"
                            from={{ ...info.look, name: message.actor.displayName, pose: 'idle' }}
                          >
                            {@render prose(message.content)}
                          </Message>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            class="rounded-full text-muted-foreground opacity-70 group-hover:opacity-100"
                            aria-label="このメッセージに返信"
                            onclick={() => replyTo(message)}
                          >
                            <Reply class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
                          </Button>
                        </div>
                      {:else}
                        <p class="rounded-2xl bg-muted px-3.5 py-2 text-sm text-muted-foreground">
                          {message.content}
                        </p>
                      {/if}
                    </div>
                    {#if message.context}
                      <p
                        class="max-w-message rounded-xl border border-dashed bg-muted/50 px-3 py-2 text-xs text-muted-foreground"
                      >
                        <span class="font-semibold">引き継ぎメモ（参考）</span>
                        <span class="mt-1 block whitespace-pre-wrap">{message.context}</span>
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
                          class="flex w-fit max-w-full min-w-0 items-center gap-2 rounded-full border bg-card px-3 py-1 text-xs text-muted-foreground hover:bg-accent"
                          onclick={() => openWorkDetail(work.workId)}
                        >
                          <ClipboardList
                            class="size-3.5 shrink-0"
                            aria-hidden="true"
                            strokeWidth={1.75}
                          />
                          <span class="shrink-0 font-semibold text-foreground">作業</span>
                          <span class="min-w-0 truncate">{work.title}</span>
                          <span class="shrink-0">{info.member.displayName}</span>
                          <span class="shrink-0 whitespace-nowrap">
                            {workStatusLabel(work.status)}
                          </span>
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
                      {#if turn.state === 'running' || turn.state === 'pending'}
                        <div class="flex items-end gap-1">
                          {#if turn.partialText !== undefined && turn.partialText.length > 0}
                            <Message
                              role="peer"
                              from={{ ...info.look, name: info.member.displayName, pose: 'idle' }}
                              streaming
                            >
                              {@render prose(turn.partialText, true)}
                            </Message>
                          {:else if turn.state === 'running'}
                            <Message role="thinking" typing>
                              {turn.optional
                                ? `${info.member.displayName} が補足を検討中…`
                                : `${info.member.displayName} が返信中…`}
                            </Message>
                          {/if}
                          {#if turn.state === 'running'}
                            {const stopsRound = activeTurns.some(
                              (other) =>
                                other.turnId !== turn.turnId &&
                                other.messageId === turn.messageId &&
                                other.roundId === turn.roundId &&
                                (other.slot ?? 0) > (turn.slot ?? 0) &&
                                other.attempt === 1,
                            )}
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              class="rounded-full text-muted-foreground"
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
                          class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
                        >
                          <span>{info.member.displayName} の返信に失敗しました。</span>
                          {#if retryable(turn)}
                            <Button
                              variant="secondary"
                              size="sm"
                              class="rounded-full"
                              onclick={() => void retry(turn.turnId)}
                            >
                              <ArchiveRestore
                                class="size-3.5"
                                aria-hidden="true"
                                strokeWidth={1.75}
                              />
                              再試行
                            </Button>
                          {/if}
                        </div>
                      {:else if turn.state === 'cancelled' && retryable(turn)}
                        <div class="flex items-center gap-2 text-sm text-muted-foreground">
                          <span>{info.member.displayName} の返信を停止しました。</span>
                          <Button
                            variant="secondary"
                            size="sm"
                            class="rounded-full"
                            onclick={() => void retry(turn.turnId)}
                          >
                            <ArchiveRestore
                              class="size-3.5"
                              aria-hidden="true"
                              strokeWidth={1.75}
                            />
                            再試行
                          </Button>
                        </div>
                      {/if}
                    {/each}
                  </li>
                {/each}
              </ol>
            {/if}
          </div>
        </div>
        {#if !followingLatest}
          <Button
            variant="secondary"
            size="sm"
            class="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-sm"
            onclick={jumpToLatest}
          >
            最新へ
          </Button>
        {/if}
      </div>

      <div class="shrink-0 border-t bg-background px-4 pt-3 pb-4 sm:px-6">
        {#if archived}
          <p class="py-2 text-center text-sm text-muted-foreground">
            アーカイブ済みのため新しいメッセージは送れません。
          </p>
        {:else}
          {#if replyTarget !== undefined}
            <div class="mb-2 flex items-center gap-2 rounded-lg bg-muted px-3 py-1.5 text-xs">
              <Reply
                class="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden="true"
                strokeWidth={1.75}
              />
              <span class="min-w-0 flex-1 truncate">
                {authorName(replyTarget.messageId)}: {snippet(replyTarget.content)}
              </span>
              <button
                type="button"
                class="rounded-full p-0.5 text-muted-foreground hover:text-foreground"
                aria-label="返信先を解除"
                onclick={() => room.setReplyTarget(workspaceId, undefined)}
              >
                <X class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
              </button>
            </div>
          {/if}
          {#if workspace !== undefined && workspace.members.length > 1 && !pickerOpen}
            <div class="mb-2 flex min-w-0 flex-col gap-1">
              <div class="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                <button
                  type="button"
                  aria-pressed={everyone}
                  class={cn(
                    'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-1 text-xs transition-colors',
                    everyone
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'bg-background text-muted-foreground hover:bg-accent hover:text-foreground',
                  )}
                  onclick={() => {
                    const next = !everyone
                    everyoneEpoch = next ? room.membershipEpoch : null
                    if (next) {
                      room.setMentions(workspaceId, [])
                      room.setReplyTarget(workspaceId, undefined)
                    }
                  }}
                >
                  <UsersRound class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
                  全員
                </button>
                {#if !everyone}
                  {#each workspace.members as member (member.agentId)}
                    {const info = $derived(agentLook(member.agentId))}
                    {const available = $derived(
                      memberActive(member.agentId, agents, workspace.members),
                    )}
                    {const capped = $derived(
                      !mentions.includes(member.agentId) &&
                        mentions.length >= WORKSPACE_MENTION_LIMIT,
                    )}
                    <button
                      type="button"
                      aria-pressed={mentions.includes(member.agentId)}
                      class={cn(
                        'inline-flex max-w-48 shrink-0 items-center gap-1.5 rounded-full border px-2 py-1 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40',
                        mentions.includes(member.agentId)
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'bg-background text-muted-foreground hover:bg-accent hover:text-foreground',
                      )}
                      disabled={!available || capped}
                      onclick={() => toggleMention(member.agentId)}
                    >
                      <AgentAvatar {...info.look} size={20} badge={false} />
                      <span class="truncate">{member.displayName}</span>
                    </button>
                  {/each}
                {/if}
              </div>
              {#if !everyone && mentions.length >= WORKSPACE_MENTION_LIMIT}
                <p role="status" class="min-w-0 text-xs/5 wrap-break-word text-muted-foreground">
                  選択できる宛先は最大{
                    WORKSPACE_MENTION_LIMIT
                  }人です。外すと別のメンバーを選べます。
                </p>
              {/if}
            </div>
          {/if}
          {#if pickerOpen}
            <div class="mb-2 rounded-lg border bg-muted/40 p-3">
              <div class="mb-2 flex items-center justify-between gap-2">
                <p class="text-sm">誰に返信しますか？</p>
                <button
                  type="button"
                  class="rounded-full p-0.5 text-muted-foreground hover:text-foreground"
                  aria-label="宛先選択を閉じる"
                  onclick={() => (pickerOpen = false)}
                >
                  <X class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
                </button>
              </div>
              <div class="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
                {#each activeMembers as member (member.agentId)}
                  {const info = $derived(agentLook(member.agentId))}
                  <Button
                    variant="secondary"
                    size="sm"
                    class="max-w-56 min-w-0 rounded-full"
                    disabled={sending}
                    onclick={() => void send(member.agentId)}
                  >
                    <AgentAvatar {...info.look} size={20} badge={false} />
                    <span class="truncate">{member.displayName}</span>
                  </Button>
                {/each}
              </div>
            </div>
          {/if}
          <div class="mx-auto w-full max-w-composer">
            <form
              class="flex items-end gap-1 rounded-3xl border bg-background p-2 shadow-lg transition-colors focus-within:border-input"
              onsubmit={(event) => {
                event.preventDefault()
                void send()
              }}
            >
              <Textarea
                bind:ref={composerBox}
                value={draft}
                rows={1}
                placeholder="メッセージを入力…"
                aria-label="メッセージ"
                class="max-h-32 min-h-8 flex-1 resize-none self-center border-0 bg-transparent px-2 py-1 text-base/6 shadow-none outline-none"
                oninput={(event) => setDraft(event.currentTarget.value)}
                onkeydown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
                    event.preventDefault()
                    void send()
                  }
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
              >
                <Send class="size-4" aria-hidden="true" strokeWidth={1.75} />
              </Button>
            </form>
          </div>
        {/if}
      </div>
    </div>

    <aside class="hidden w-72 shrink-0 border-s xl:flex xl:flex-col">
      {@render memberPanel(desktop.current)}
    </aside>
  </div>
</div>

<Drawer.Root bind:open={() => detailsOpen, setDetailsOpen}>
  <Drawer.Content
    side={phone.current ? 'bottom' : 'right'}
    aria-label="メンバーと詳細"
    showCloseButton={false}
    class={cn(phone.current ? 'rounded-t-3xl px-4 pt-2 open:gap-2' : 'w-panel p-0')}
  >
    {#if phone.current}
      <div class="mx-auto h-1 w-9 shrink-0 rounded-full bg-input" aria-hidden="true"></div>
    {/if}
    <div class="flex items-center justify-end px-4 pt-2">
      <Drawer.Close variant="ghost" size="icon-sm" class="rounded-full" aria-label="閉じる">
        <X aria-hidden="true" strokeWidth={1.75} />
      </Drawer.Close>
    </div>
    {@render memberPanel(!desktop.current)}
  </Drawer.Content>
</Drawer.Root>

<Dialog.Root bind:open={memoryOpen}>
  <Dialog.Content>
    <Dialog.Header>
      <Dialog.Title>Workspace のメモリ</Dialog.Title>
    </Dialog.Header>
    <div class="flex max-h-96 flex-col gap-3 overflow-y-auto">
      {#if memoryError !== undefined}
        <div class="flex items-center justify-between gap-2 rounded-lg border p-3 text-xs">
          <span>メモリを読み込めませんでした: {memoryError}</span>
          <Button size="sm" variant="ghost" onclick={() => void openMemoryPanel()}>再試行</Button>
        </div>
      {/if}
      {#if memoriesQuery.current === undefined && memoryError === undefined}
        <p class="text-sm text-muted-foreground">メモリを読み込み中…</p>
      {/if}
      {#each memoryDisplay as memory (memory.memoryId)}
        <div class="flex flex-col gap-2 rounded-lg border p-3">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-semibold">{memoryScopeLabel(memory)}</span>
            <span class="text-xs text-muted-foreground">{memoryKindLabel(memory.kind)}</span>
          </div>
          {#if editingMemory === memory.memoryId}
            <Textarea
              aria-label="メモリの内容"
              aria-invalid={memoryTooLong}
              aria-describedby={memoryTooLong ? 'memory-too-long' : undefined}
              value={editMemoryContent}
              oninput={(event) => (editMemoryContent = event.currentTarget.value)}
            />
            {#if memoryTooLong}
              <p id="memory-too-long" class="text-xs text-destructive">
                {MEMORY_CONTENT_LIMIT.toLocaleString(
                  'ja-JP',
                )}文字以内にしてください（現在{editMemoryContent
                  .trim()
                  .length.toLocaleString('ja-JP')}文字）
              </p>
            {/if}
            <select
              class="h-8 w-full rounded-md border bg-background px-2 text-xs"
              aria-label="移動先"
              value={editMemoryScope}
              onchange={(event) => (editMemoryScope = event.currentTarget.value)}
            >
              {#each memoryMoveTargets(memory, memoryScopeOptions) as scope (scope)}
                <option value={scope}>{memoryScopeOptionLabel(scope)}</option>
              {/each}
            </select>
            {#if moveTargetPreview(memory).length > 0}
              <p class="text-xs text-muted-foreground">移動後: {moveTargetPreview(memory)}</p>
            {/if}
            <div class="flex justify-end gap-1">
              <Button
                variant="ghost"
                size="sm"
                disabled={memorySaving}
                onclick={() => (editingMemory = undefined)}
              >
                キャンセル
              </Button>
              <Button
                size="sm"
                disabled={memorySaving || memoryTooLong}
                onclick={() => void saveMemoryEdit(memory)}
              >
                保存
              </Button>
            </div>
          {:else}
            <p class="text-sm">{memory.content}</p>
            <p class="text-xs text-muted-foreground">{memorySourceLabel(memory)}</p>
            {#if
              (memory.source.kind === 'workspace' || memory.source.kind === 'agent') &&
              memory.source.entries !== undefined &&
              memory.source.available &&
              !unavailableSources.has(memory.memoryId)
            }
              <div class="flex flex-col gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  class="justify-start px-0 text-xs"
                  disabled={sourceLoading && sourceOpen === memory.memoryId}
                  onclick={() => void openMemorySource(memory)}
                >
                  {sourceOpen === memory.memoryId ? '出典を閉じる' : '出典を開く'}
                </Button>
                {#if sourceOpen === memory.memoryId}
                  {#if sourceLoading}
                    <p class="text-xs text-muted-foreground">出典を確認中…</p>
                  {:else if sourceError !== undefined}
                    <p class="text-xs text-muted-foreground">{sourceError}</p>
                  {:else if sourceQuote !== undefined}
                    {#if sourceConversationName !== undefined}
                      <p class="text-xs text-muted-foreground">{sourceConversationName}</p>
                    {/if}
                    <p class="rounded-md bg-muted p-2 text-xs">「{sourceQuote}」</p>
                  {/if}
                {/if}
              </div>
            {/if}
            {#if confirmDeleteMemory === memory.memoryId}
              <div
                class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 p-2 text-xs"
              >
                <span>このメモリを削除しますか？</span>
                <div class="flex gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    onclick={() => (confirmDeleteMemory = undefined)}
                  >
                    キャンセル
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={memorySaving || archived}
                    onclick={() => void deleteMemory(memory)}
                  >
                    削除する
                  </Button>
                </div>
              </div>
            {:else}
              <div class="flex justify-end gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={memorySaving || archived}
                  onclick={() => startMemoryEdit(memory)}
                >
                  編集
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  class="rounded-full text-muted-foreground"
                  aria-label="メモリを削除"
                  disabled={memorySaving || archived}
                  onclick={() => void deleteMemory(memory)}
                >
                  <Trash2 class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
                </Button>
              </div>
            {/if}
          {/if}
        </div>
      {:else}
        {#if memoriesQuery.current !== undefined}
          <p class="text-sm text-muted-foreground">まだメモリはありません。</p>
        {/if}
      {/each}
      {#if memoryNext !== undefined}
        <Button
          variant="secondary"
          size="sm"
          disabled={memoryBusy}
          onclick={() => void loadMoreMemories()}
        >
          {memoryLoadingMore ? '読み込み中…' : 'もっと見る'}
        </Button>
      {/if}
    </div>
  </Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={editOpen}>
  <Dialog.Content>
    <Dialog.Header>
      <Dialog.Title>Workspace を編集</Dialog.Title>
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
      <Field.Root>
        <Field.Label>指示（任意）</Field.Label>
        <Textarea bind:value={editInstructions} rows={5} maxlength={8000} class="min-h-24" />
      </Field.Root>
      <Dialog.Footer>
        <Dialog.Close variant="secondary">キャンセル</Dialog.Close>
        <Button type="submit" disabled={saving || editName.trim().length === 0}>保存</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
