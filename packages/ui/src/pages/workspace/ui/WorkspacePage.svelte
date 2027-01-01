<script lang="ts">
  import { goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import ArchiveRestore from '@lucide/svelte/icons/archive-restore'
  import ArrowLeft from '@lucide/svelte/icons/arrow-left'
  import AtSign from '@lucide/svelte/icons/at-sign'
  import Check from '@lucide/svelte/icons/check'
  import ClipboardPlus from '@lucide/svelte/icons/clipboard-plus'
  import Info from '@lucide/svelte/icons/info'
  import Reply from '@lucide/svelte/icons/reply'
  import Send from '@lucide/svelte/icons/send'
  import Square from '@lucide/svelte/icons/square'
  import Trash2 from '@lucide/svelte/icons/trash-2'
  import UsersRound from '@lucide/svelte/icons/users-round'
  import X from '@lucide/svelte/icons/x'
  import { isHttpError } from '@sveltejs/kit'
  import { tick } from 'svelte'
  import { on } from 'svelte/events'
  import { MediaQuery, SvelteMap, SvelteSet, SvelteURLSearchParams } from 'svelte/reactivity'
  import { AgentAvatar, agentIdentity } from '#entities/agent/index.js'
  import { loadStreamdown, Message } from '#entities/message/index.js'
  import { formatFailureReason, reasonOf } from '#shared/api/failure.js'
  import { useMount, watch } from '#shared/lib/effects/index.js'
  import { held } from '#shared/lib/last-value.svelte.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import * as Drawer from '#shared/ui/drawer/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as Popover from '#shared/ui/popover/index.js'
  import * as Select from '#shared/ui/select/index.js'
  import * as Tabs from '#shared/ui/tabs/index.js'
  import { Textarea } from '#shared/ui/textarea/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import {
    memberActive,
    recipientProblem,
    repeatsPendingSend,
    singleMemberReplacementNeeded,
    type PendingSend,
  } from '../../../entities/workspace/model/member-selection.js'
  import { fileRequestSource } from '../../../entities/workspace/model/work-request.js'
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
  } from '../../../widgets/app-shell/api/workspace.remote.js'
  import WorkspaceMembers from '../../../widgets/workspace-members-panel/ui/WorkspaceMembers.svelte'
  import FilePanel from '../../../widgets/workspace-work-panel/ui/FilePanel.svelte'
  import WorkDecision from '../../../widgets/workspace-work-panel/ui/WorkDecision.svelte'
  import WorkFileLinks from '../../../widgets/workspace-work-panel/ui/WorkFileLinks.svelte'
  import WorkPanel, { workStatus } from '../../../widgets/workspace-work-panel/ui/WorkPanel.svelte'
  import WorkspaceFilePreview from '../../../widgets/workspace-work-panel/ui/WorkspaceFilePreview.svelte'
  import { createMemoryListEpoch, memoryMoveTargets } from '../model/memory-panel.js'
  import type { createWorkspaceRoomState } from '../../../entities/workspace/model/workspace-state.svelte.js'
  import type { WORKSPACE_MENTION_LIMIT as WorkspaceMentionLimit } from '@kodama/agents/protocol'
  import type {
    AgentSummary,
    WorkspaceMemberView,
    WorkspaceFileView,
    WorkspaceMemoryView,
  } from '@kodama/agents/protocol'
  import type { Snippet } from 'svelte'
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
  let startRequest = $state<string | undefined>()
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
  const waiting = $derived(
    works.filter((work) => work.status === 'waiting_input' || work.status === 'waiting_approval'),
  )
  function changePanel(next: string): void {
    panel = next
    if (!fileDetailOpen && workDetailOpen && next !== 'work') {
      void goto(resolve('/(app)/workspaces/[workspaceId]', { workspaceId }), { reset: false })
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
  function openFileFrom(file: WorkspaceFileView): void {
    if (!fileDetailOpen && document.activeElement instanceof HTMLElement)
      fileOrigin = document.activeElement
    expandedFile = false
    detailsOpen = false
    const params = new SvelteURLSearchParams(page.url.search)
    params.set('file', file.fileId)
    void goto(resolve(`/(app)/workspaces/[workspaceId]?${params.toString()}`, { workspaceId }), {
      reset: false,
      replace: fileDetailOpen,
      state: fileDetailOpen ? page.state : { workspaceFileOpened: true },
    })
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
        ? resolve('/(app)/workspaces/[workspaceId]', { workspaceId })
        : resolve(`/(app)/workspaces/[workspaceId]?${params.toString()}`, { workspaceId }),
      { reset: false, replace: true },
    )
  }
  function setDetailsOpen(next: boolean): void {
    const wasOpen = detailsOpen
    detailsOpen = next
    if (!next && wasOpen && !desktop.current && workDetailOpen && !fileDetailOpen) {
      void goto(resolve('/(app)/workspaces/[workspaceId]', { workspaceId }), {
        reset: false,
      })
    }
  }
  function openWorkDetail(workId: string): void {
    if (!desktop.current) detailsOpen = true
    void goto(
      resolve(`/(app)/workspaces/[workspaceId]?work=${encodeURIComponent(workId)}`, {
        workspaceId,
      }),
      { reset: false },
    )
  }
  function requestWorkFrom(messageId: string): void {
    startFiles = []
    changePanel('work')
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
  function requestWorkForFile(file: WorkspaceFileView): void {
    startFiles = [file.fileId]
    startRequest = fileRequestSource(file, room.messages)
  }
  const targetMessageId = $derived(page.url.searchParams.get('message') || undefined)
  let scrolledTarget: string | undefined
  let followGeneration = 0

  async function centerMessage(target: string, generation: number): Promise<void> {
    await tick()
    if (generation !== followGeneration || targetMessageId !== target || disposed) return
    const viewport = scroller
    if (!viewport) return
    const element = viewport.querySelector(`[data-message-id="${CSS.escape(target)}"]`)
    if (!element) return
    scrolledTarget = target
    const message = element.getBoundingClientRect()
    const top = viewport.getBoundingClientRect().top + viewport.clientTop
    const inset = Math.max(0, (viewport.clientHeight - message.height) / 2)
    viewport.scrollTop += message.top - top - inset
    followingLatest = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1
  }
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

  function memoryScopeLabel(scope: string): string {
    if (scope.startsWith('workspace:')) return 'このワークスペース'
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
      return 'このワークスペースの全メンバーが利用できます。'
    if (editMemoryScope.startsWith('shared:'))
      return `共有スペース「${editMemoryScope.slice('shared:'.length)}」のメンバーが利用できます。`
    const member = memberMap.get(editMemoryScope.slice('agent:'.length))
    if (member === undefined) return '利用できるメンバーを確認できません。'
    return `${member.displayName} が他のワークスペースやDMでも使えるようになります。`
  }

  async function openMemoryPanel(): Promise<void> {
    memoryEpoch.invalidate()
    memoryLoadingMore = false
    resetMemoryDialog()
    unavailableSources.clear()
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
    confirmDeleteMemory = undefined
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
  let disposed = false
  let picker = $state<'select' | 'send'>()
  let everyoneEpoch = $state<number | null>(null)
  const everyone = $derived(everyoneEpoch === room.membershipEpoch && activeMembers.length > 1)
  let detailsOpen = $state(false)
  let editOpen = $state(false)
  let editBase = $state.raw({ name: '', instructions: '' })
  let editName = $state('')
  let editInstructions = $state('')
  let saving = $state(false)
  let composerBox: HTMLTextAreaElement | null = $state(null)
  let scroller: HTMLElement | undefined
  let followingLatest = $derived(targetMessageId === undefined)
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
      if (!link || !link.ready) {
        followGeneration += 1
        scrolledTarget = undefined
        return
      }
      if (link.target === scrolledTarget) return
      scrolledTarget = undefined
      if (link.loading) return
      if (link.found) void centerMessage(link.target, ++followGeneration)
      else if (!link.hasOlder) scrolledTarget = link.target
      else if (!link.failed) void room.loadOlder()
    },
  )

  const pendingDeepLink = () => targetMessageId !== undefined && scrolledTarget !== targetMessageId
  const followLatest: Attachment<HTMLElement> = (content) => {
    const viewport = content.parentElement
    if (!viewport) return
    scroller = viewport
    let followedTop = 0
    const updatePosition = () => {
      if (fileOnly || !followingLatest || pendingDeepLink()) return
      viewport.scrollTop = viewport.scrollHeight
      followedTop = viewport.scrollTop
    }
    const onscroll = () => {
      if (fileOnly || pendingDeepLink()) return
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

  async function loadEarlierMessages(): Promise<void> {
    const viewport = scroller
    const anchor = viewport?.querySelector('[data-message-id]')
    if (!viewport || !anchor) return
    const generation = followGeneration
    const scrollTop = viewport.scrollTop
    const anchorOffset = () =>
      anchor.getBoundingClientRect().top - viewport.getBoundingClientRect().top
    const offset = anchorOffset()
    await room.loadOlder()
    await tick()
    if (
      generation !== followGeneration ||
      viewport !== scroller ||
      fileOnly ||
      followingLatest ||
      !anchor.isConnected ||
      viewport.scrollTop !== scrollTop
    )
      return
    viewport.scrollTop += anchorOffset() - offset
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
      if (!needsRegistry) {
        await Promise.allSettled(pendingQueues)
      } else {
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
        if (disposed || room.workspaceId !== id || archived) return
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
          picker = 'send'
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
      if (disposed || room.workspaceId !== id || archived) return
      if (room.pendingSend(id)?.requestId !== pending?.requestId) return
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
    picker = undefined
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
        picker = 'send'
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

  function chooseRecipient(agentId: string): void {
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
      toast('ワークスペースを更新できませんでした', {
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
        wasArchived
          ? 'ワークスペースを復元できませんでした'
          : 'ワークスペースをアーカイブできませんでした',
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
    const membershipEpoch = room.membershipEpoch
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
    if (disposed || room.workspaceId !== id || workspace === undefined || archived) return
    const afterReplace = singleMemberReplacementNeeded(workspace.members, latestAgents)
    if (room.membershipEpoch !== membershipEpoch || afterReplace !== beforeReplace) {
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
  const optionClass =
    'w-full justify-start px-2 text-sm aria-pressed:bg-live-soft aria-pressed:text-live'
  const canSend = $derived(draft.trim().length > 0 && !sending && !archived)
</script>

{#snippet prose(content: string, streaming = false)}
  {#if typeof Streamdown === 'function'}
    <Streamdown {content} {streaming} />
  {:else}
    <p class="whitespace-pre-wrap">{content}</p>
  {/if}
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

<div class={cn('flex min-h-0 min-w-0 flex-col bg-background', fileOnly ? 'w-0' : 'flex-1')}>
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
        <ArrowLeft aria-hidden="true" strokeWidth={1.75} />
      </Button>
    {/if}
    <div class="flex min-w-0 flex-1 items-baseline gap-2">
      <h1 class="min-w-0 truncate text-lg/6 font-semibold tracking-tight">
        {workspace?.name ?? 'ワークスペース'}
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
        <div
          role="region"
          aria-label="ワークスペースの会話"
          class={cn(
            'min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-4 py-5 sm:scrollbar-gutter-stable sm:px-6',
            followingLatest && '[overflow-anchor:none]',
          )}
        >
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
                    onclick={() => void loadEarlierMessages()}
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
                        'rounded-2xl ring-2 ring-live/60',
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
                        <div class="flex w-full items-end justify-end gap-1">
                          {@render replyButton(message)}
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
                        <div class="flex max-w-full items-end gap-1">
                          <Message
                            role="peer"
                            from={{ ...info.look, name: message.actor.displayName, pose: 'idle' }}
                          >
                            {@render prose(message.content)}
                          </Message>
                          {@render replyButton(message)}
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
                          {@render workStatus(work.status)}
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
                            <Message
                              role="thinking"
                              class="min-w-0 wrap-anywhere text-muted-foreground"
                              typing
                            >
                              {turn.optional
                                ? `${info.member.displayName} が補足を検討中…`
                                : `${info.member.displayName} が返信中…`}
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
                          <span>{info.member.displayName} の返信に失敗しました。</span>
                          {#if retryable(turn)}
                            <Button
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
                        <div
                          class="flex flex-wrap items-center gap-2 text-sm wrap-anywhere text-muted-foreground"
                        >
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
        {#if !followingLatest}
          <Button
            variant="secondary"
            size="sm"
            class={cn(
              'absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-sm',
              waiting.length > 0 && 'border-live/40 text-live hover:bg-live-soft',
            )}
            onclick={jumpToLatest}
          >
            {waiting.length > 0 ? `確認待ちの作業 ${waiting.length}件を見る` : '最新へ'}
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
          <div class="mx-auto w-full max-w-composer">
            <form
              class="flex items-end gap-1 rounded-3xl border bg-background p-2 shadow-lg transition-colors focus-within:border-live"
              onsubmit={(event) => {
                event.preventDefault()
                void send()
              }}
            >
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
                value={draft}
                rows={1}
                placeholder="メッセージを入力…"
                aria-label="メッセージ"
                class="max-h-32 min-h-8 flex-1 resize-none self-center overscroll-y-contain border-0 bg-transparent px-2 py-1 text-base/6 shadow-none outline-none"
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

    <WorkPanel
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
</div>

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
    bind:open={() => detailsOpen || editOpen || memoryOpen || requesting, setDetailsOpen}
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
          onmemory={() => void openMemoryPanel()}
          onarchive={() => void toggleArchive()}
          onadd={(id) => void addMember(id)}
          onremove={removeMember}
          onparticipation={saveParticipation}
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
        {@render memoryDialog()}
        {@render editDialog()}
      {/if}
    {/snippet}
  </Drawer.Panel>
{/snippet}

{#snippet memoryDialog()}
  <Dialog.Root bind:open={memoryOpen}>
    <Dialog.Content>
      <Dialog.Header>
        <Dialog.Title>ワークスペースのメモリ</Dialog.Title>
      </Dialog.Header>
      <div
        class="flex max-h-[60dvh] min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain wrap-anywhere"
      >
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
              <span class="text-xs font-semibold">{memoryScopeLabel(memory.scope)}</span>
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
              <Select.Root
                class="w-full"
                aria-label="移動先"
                value={editMemoryScope}
                onchange={(event) => (editMemoryScope = event.currentTarget.value)}
              >
                {#each memoryMoveTargets(memory, memoryScopeOptions) as scope (scope)}
                  <Select.Item value={scope}>{memoryScopeLabel(scope)}</Select.Item>
                {/each}
              </Select.Root>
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
                  disabled={memorySaving || memoryTooLong || !editMemoryContent.trim()}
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
                    aria-expanded={sourceOpen === memory.memoryId}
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
{/snippet}

{#snippet editDialog()}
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
{/snippet}
