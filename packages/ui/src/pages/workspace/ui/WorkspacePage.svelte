<script lang="ts">
  import { browser } from '$app/env'
  import { afterNavigate, beforeNavigate, goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import { untrack } from 'svelte'
  import { MediaQuery, SvelteMap, SvelteSet } from 'svelte/reactivity'
  import { DEDICATED_IDENTITY, isListed, isReadable, mainAgentOf } from '#entities/agent/index.js'
  import { Composer, type DraftFile } from '#features/compose-message/index.js'
  import {
    MOVE_WORDS,
    movesOf,
    reportMove,
    reportRename,
    reportUndo,
  } from '#features/manage-agent/index.js'
  import { refreshAgentReads } from '#features/manage-agent/model/reads.js'
  import { answerWithin } from '#shared/api/answer-within.js'
  import { formatFailureReason, isRefused } from '#shared/api/failure.js'
  import { createQueryRefresh } from '#shared/api/query-refresh.js'
  import { readAgain } from '#shared/api/read-again.js'
  import {
    parseSettingsHash,
    settingsHash,
    type SettingsRoute,
  } from '#shared/config/settings-route.js'
  import { encodeAgentId } from '#shared/lib/agent-id-url.js'
  import { createDeviceNotices } from '#shared/lib/device-notices.svelte.js'
  import { useInterval, useMount, useTimeout, watch } from '#shared/lib/effects/index.js'
  import { held } from '#shared/lib/held.svelte.js'
  import { createMinuteClock } from '#shared/lib/minute-clock.svelte.js'
  import { preview } from '#shared/lib/preview.js'
  import { taskLabel } from '#shared/lib/schedule.js'
  import { toastFailure } from '#shared/lib/toast-failure.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import { toast, Toaster } from '#shared/ui/toast/index.js'
  import { Sidebar, type SidebarView } from '#widgets/agent-sidebar/index.js'
  import {
    undoOfCancel,
    type AgentTool,
    type MemoryRevision,
    type ReservationMove,
  } from '#widgets/profile-panel/index.js'
  import { createWorkspaceReads, type InitialReads } from '../api/initial-reads.js'
  import {
    agentDetails,
    agentHistory,
    agentMemories,
    agentState,
    createFirstAgent,
    forgetMemory,
    manageReservation,
    downloadArtifact,
    filesAvailability,
    previewOffice,
    restoreFile,
    handoffsForRequests,
    readNotifications,
    reviseMemory,
    resolveApproval,
    saveSettings,
    workspaceHistory,
  } from '../api/workspace.remote.js'
  import { workActivity } from '../model/activity.js'
  import { resolveAgentRoute } from '../model/agent-route.js'
  import { createAdditionWatch, createNewsWatch, createRoomWatch } from '../model/away-news.js'
  import { createWorkspaceComposer } from '../model/composer-state.svelte.js'
  import {
    isSavable,
    modelFor,
    modelOptions,
    providerOptions,
    rebaseEdit,
    sameEdit,
    selectedAgentOf,
    sendRefusal,
    sidebarRows,
    streamKeyOf,
    refreshMcpLabels,
    toolRows,
  } from '../model/connect.js'
  import {
    deletedFiles,
    lastFileStep,
    MAX_TRACKED_FILES,
    type DeletedFile,
  } from '../model/deleted-files.js'
  import { createAgentEventStream } from '../model/event-stream.svelte.js'
  import {
    canRetryRewrite,
    createHandoffGroups,
    createHandoffRequestBatches,
    handoffQueriesForRequests,
    handoffRevision,
  } from '../model/handoff-requests.js'
  import { createLiveWorkspace } from '../model/live.svelte.js'
  import { createApplyGate } from '../model/outbox.js'
  import { createSettingsReload } from '../model/reload.svelte.js'
  import { parseReviewView, reviewViewParams } from '../model/review-view.js'
  import { createWorkspaceRoomState } from '../model/room-state.svelte.js'
  import { createSettingsEditor } from '../model/settings-editor.svelte.js'
  import {
    emptyLive,
    memoryTranscript,
    replayed,
    unansweredInput,
    withEarlier,
    type AgentLive,
  } from '../model/transcript.js'
  import {
    mergeWorkspaceLists,
    replaceWorkspaceOverrides,
    upsertWorkspaceOverride,
    waitingWorkspacesFromSummaries,
  } from '../model/workspace-list.js'
  import HandoffCards from './HandoffCards.svelte'
  import { initialReviewList } from './Reviews.svelte'
  import ReviewsPage, { type ReviewSaveState } from './ReviewsPage.svelte'
  import Transcript from './Transcript.svelte'
  import WaitingRooms from './WaitingRooms.svelte'
  import Workspace from './Workspace.svelte'
  import WorkspaceCreateDialog from './WorkspaceCreateDialog.svelte'
  import WorkspaceEmptyStates from './WorkspaceEmptyStates.svelte'
  import WorkspaceRoom from './WorkspaceRoom.svelte'
  import WorkspaceStatusCallouts from './WorkspaceStatusCallouts.svelte'
  import type { CancelledReservation } from '../model/cancelled-reservation.js'
  import type {
    AgentCatalog,
    AgentSummary,
    HandoffView,
    MemoryView,
    ResolveDeferredCallRequest,
    WorkspaceSummary,
    WorkspaceView,
  } from '@kodama/agents/protocol'

  let {
    onsettingssaved,
    routeAgentId,
    routeWorkspaceId,
    initial,
  }: {
    onsettingssaved: () => void
    routeAgentId?: string
    routeWorkspaceId?: string
    initial: InitialReads
  } = $props()

  const REGISTRY_REFRESH_MS = 30_000
  const MEMORY_REFRESH_MS = 5_000
  const MAX_MEMORY_PAGES = 40
  const MAX_HISTORY_PAGES = 40
  const TRANSITION_REFRESH_MS = 2_000
  const FAILED_READ_RETRY_MS = 5_000
  const SAVE_DELAY_MS = 600
  const STARTERS = [
    'できることを教えて',
    '最近の気になるニュースを調べて、要点を3つにまとめて',
    '毎朝9時に、今日やることを確認して',
  ]

  const reads = untrack(() => createWorkspaceReads(initial))
  const { registry, unread, catalog: tools, missingProviders: firstAgent } = reads
  const registryReads = createQueryRefresh<void>(() => registry)
  const unreadReads = createQueryRefresh<void>(() => unread)
  const seedReads = createQueryRefresh<void>(() => firstAgent)
  const catalogReads = createQueryRefresh<void>(() => tools)
  const detailReads = createQueryRefresh(reads.details)

  function refreshRegistry(): Promise<void> {
    void unreadReads.refresh()
    void blockedReads.refresh()
    return registryReads.refresh()
  }

  const phone = new MediaQuery('(width < 64rem)', false)
  const clock = createMinuteClock()
  let workspaceView: Workspace | undefined = $state()
  let sidebarView = $state<SidebarView>({ top: 0, limits: {} })
  let workspacePane = $state<'list' | 'conversation'>('conversation')
  let reviewList = $state(initialReviewList())
  let reviewSave = $state<ReviewSaveState>({ saving: false })
  let workspaceOverrides = $state<Record<string, WorkspaceSummary>>({})
  let pinnedWorkspaces = $state<Record<string, boolean>>({})
  let createWorkspaceOpen = $state(false)
  let pinsLoaded = false
  function loadWorkspacePins(): void {
    if (pinsLoaded) return
    pinsLoaded = true
    try {
      const stored: unknown = JSON.parse(localStorage.getItem('kodama.workspace.pins') ?? '{}')
      if (typeof stored === 'object' && stored !== null && !Array.isArray(stored)) {
        pinnedWorkspaces = Object.fromEntries(
          Object.entries(stored).filter((entry): entry is [string, boolean] => entry[1] === true),
        )
      }
    } catch {
      pinnedWorkspaces = {}
    }
  }

  function toggleWorkspacePin(workspaceId: string): void {
    const next = { ...pinnedWorkspaces }
    if (next[workspaceId] === true) delete next[workspaceId]
    else next[workspaceId] = true
    pinnedWorkspaces = next
    try {
      localStorage.setItem('kodama.workspace.pins', JSON.stringify(next))
    } catch {
      return
    }
  }

  const memberProfiles = $derived(
    (registry.current?.agents ?? []).map((agent) => ({
      agentId: agent.agentId,
      displayName: agent.displayName,
      ...(agent.avatar === undefined ? {} : { avatar: agent.avatar }),
      status: agent.status,
    })),
  )
  const liveWorkspaces = $derived(
    mergeWorkspaceLists(registry.current?.workspaces ?? [], workspaceOverrides, memberProfiles),
  )
  const blockedReads = createQueryRefresh<void>(() => reads.waitingRooms)
  const blockedRooms = $derived(reads.waitingRooms.current ?? [])
  const waitingRooms = $derived(waitingWorkspacesFromSummaries(liveWorkspaces, blockedRooms))

  function upsertWorkspace(summary: WorkspaceSummary): void {
    workspaceOverrides = upsertWorkspaceOverride(
      workspaceOverrides,
      summary,
      registry.current?.workspaces ?? [],
      memberProfiles,
    )
  }

  const sidebarWorkspaces = $derived(
    liveWorkspaces.map((workspace) => ({
      workspaceId: workspace.workspaceId,
      name: workspace.name,
      status: workspace.status,
      unread: workspace.unreadCount,
      working: workspace.working,
      awaitingReply: blockedRooms.includes(workspace.workspaceId),
      updatedAt: new Date(workspace.updatedAt).toISOString(),
      members: workspace.members,
      pinned: pinnedWorkspaces[workspace.workspaceId] === true,
    })),
  )
  const routeWorkspaceName = $derived(
    sidebarWorkspaces.find((workspace) => workspace.workspaceId === routeWorkspaceId)?.name,
  )
  const routeWorkspaceFound = $derived(
    routeWorkspaceId !== undefined &&
      liveWorkspaces.some((workspace) => workspace.workspaceId === routeWorkspaceId),
  )
  const workspaceNotFound = $derived(
    Boolean(registry.current && routeWorkspaceId !== undefined && !routeWorkspaceFound),
  )
  const room = createWorkspaceRoomState()
  useMount(() => {
    room.loadDrafts()
    room.select(routeWorkspaceId)
  })

  const known = $derived(registry.current)
  const summaries = $derived(known?.agents ?? [])
  const hasWorkingAgent = $derived(summaries.some((agent) => agent.kind === 'working'))
  const mainAgentId = $derived(mainAgentOf(summaries))
  const rows = $derived(
    sidebarRows(summaries, unread.current?.unread ?? {}, mainAgentId, unread.current?.waiting),
  )
  const routeAgentFound = $derived(
    routeAgentId !== undefined && rows.some((row) => row.agentId === routeAgentId),
  )
  const agentRoute = $derived(
    resolveAgentRoute({
      registryLoaded: Boolean(registry.current),
      routeAgentId,
      routeAgentFound,
      mainAgentId,
    }),
  )
  const agentNotFound = $derived(agentRoute.notFound)
  const reviewing = $derived(page.route.id === '/(workspace)/reviews')
  let previousChat: { agentId?: string; workspaceId?: string } = {}
  function openReviews() {
    previousChat = { agentId: currentAgentId, workspaceId: routeWorkspaceId }
    const params = reviewViewParams({ filter: reviewList.filter, repo: reviewList.repo })
    void goto(
      params.size === 0
        ? resolve('/(workspace)/reviews')
        : resolve(`/(workspace)/reviews?${params.toString()}`),
    )
  }
  function openChat() {
    if (previousChat.workspaceId) chooseWorkspace(previousChat.workspaceId)
    else if (previousChat.agentId) choose(previousChat.agentId)
    else void goto(resolve('/(workspace)'))
  }
  const currentAgentId = $derived(
    reviewing || routeWorkspaceId !== undefined
      ? undefined
      : routeAgentId !== undefined
        ? routeAgentFound
          ? routeAgentId
          : undefined
        : selectedAgentOf(rows, undefined, mainAgentId),
  )
  watch(
    () =>
      page.url.pathname === '/' &&
      mainAgentId !== undefined &&
      parseSettingsHash(page.url.hash) === undefined
        ? mainAgentId
        : undefined,
    (id) => {
      if (id)
        void goto(resolve('/(workspace)/agents/[id]', { id: encodeAgentId(id) }), {
          replace: true,
          reset: false,
        })
    },
  )
  const selected = $derived(summaries.find((agent) => agent.agentId === currentAgentId))
  const readable = $derived(
    selected?.kind === 'working' && isReadable(selected.status) ? selected.agentId : undefined,
  )
  const approvals = $derived(readable ? reads.approvals(readable) : undefined)
  const approvalPage = $derived(approvals?.current)
  let approvalsCheckedAt = $state(Date.now())
  const pendingApprovals = $derived(
    approvalPage?.calls.filter((call) => call.expiresAt > approvalsCheckedAt) ?? [],
  )
  useTimeout(
    () => {
      approvalsCheckedAt = Date.now()
      if (approvals) void readAgain(approvals)
    },
    () => {
      if (!approvals) return null
      const next = Math.min(...pendingApprovals.map((call) => call.expiresAt))
      return Number.isFinite(next) ? Math.max(0, next - Date.now()) : null
    },
  )
  const operations = $derived(readable ? reads.operations(readable) : undefined)
  const operationsNow = $derived(operations?.current)
  let viewingMemory = $state(false)
  let memoryRange = $state({ agentId: '', pages: 1 })
  const memoryPages = $derived(memoryRange.agentId === readable ? memoryRange.pages : 1)
  const memory = $derived(
    readable && viewingMemory
      ? agentMemories({ agentId: readable, pages: memoryPages })
      : undefined,
  )
  const loadedMemory = held<
    { agentId: string; page: { memories: MemoryView[]; moreMemories: boolean } } | undefined
  >(
    () => (readable && memory?.current ? { agentId: readable, page: memory.current } : undefined),
    undefined,
  )
  const memoryPage = $derived(
    loadedMemory.current?.agentId === readable ? loadedMemory.current?.page : undefined,
  )

  async function memoriesNow(agentId: string): Promise<readonly MemoryView[] | undefined> {
    if (!memory || readable !== agentId) return undefined
    return answerWithin(readAgain(memory)).then(
      () => (readable === agentId ? memory?.current?.memories : undefined),
      () => undefined,
    )
  }

  async function revise(agentId: string, revision: MemoryRevision): Promise<boolean> {
    const revised = () => toast('記憶を直しました', { variant: 'success', duration: 4000 })
    try {
      const saved = await answerWithin(reviseMemory({ agentId, ...revision }))
      if (saved) revised()
      else toast('この記憶はもうありません', { variant: 'destructive', duration: 4000 })
      await memoriesNow(agentId)
      return saved
    } catch (failure) {
      const listed = (await memoriesNow(agentId))?.find(
        ({ memoryId }) => memoryId === revision.memoryId,
      )
      if (!isRefused(failure) && listed?.content === revision.content) {
        revised()
        return true
      }
      toastFailure(
        { refused: '記憶を直せませんでした', unknown: '記憶を直せたか分かりません' },
        failure,
      )
      return false
    }
  }

  async function forget(agentId: string, memoryId: string): Promise<void> {
    const forgotten = () => toast('記憶を削除しました', { variant: 'success' })
    try {
      await answerWithin(forgetMemory({ agentId, memoryId }))
      forgotten()
      await memoriesNow(agentId)
    } catch (failure) {
      const listed = await memoriesNow(agentId)
      if (!isRefused(failure) && listed?.every((item) => item.memoryId !== memoryId)) forgotten()
      else
        toastFailure(
          { refused: '記憶を削除できませんでした', unknown: '記憶を削除できたか分かりません' },
          failure,
        )
    }
  }

  useInterval(
    () => {
      if (memory && !document.hidden && !memory.loading) void readAgain(memory)
    },
    () => (memory && memoryPages === 1 ? MEMORY_REFRESH_MS : null),
  )

  const reports = $derived(
    selected?.kind === 'dedicated' && isReadable(selected.status) ? reads.reports : undefined,
  )
  const reportHistory = $derived(memoryTranscript(reports?.current, Boolean(reports?.error)))
  let reading = $state<string>()
  let shownAgentId = untrack(() => currentAgentId)
  watch(
    () => currentAgentId,
    (agentId) => {
      if (!agentId || agentId === shownAgentId) return
      const firstShown = shownAgentId === undefined && agentId === reads.openedAgentId
      shownAgentId = agentId
      if (firstShown) return
      if (details?.ready) void detailReads.refresh(agentId)
      if (approvals?.ready) void readAgain(approvals)
      if (operations?.ready) void readAgain(operations)
    },
  )
  const ackInFlight = new SvelteSet<string>()
  watch(
    () => {
      const agentId = readable
      if (!agentId || agentId !== reading || parseSettingsHash(page.url.hash)) return undefined
      const unseen =
        (unread.current?.unread[agentId] ?? 0) > 0 ||
        operationsNow?.notifications.some((notice) => notice.readAt === null)
      return unseen ? agentId : undefined
    },
    (agentId) => {
      if (!agentId || ackInFlight.has(agentId)) return
      ackInFlight.add(agentId)
      void readNotifications(agentId)
        .catch(() => {})
        .finally(() => ackInFlight.delete(agentId))
    },
  )

  const deviceNotices = createDeviceNotices()
  function notifyAway(agentId: string, text: string, tag: string): void {
    const agent = summaries.find((agent) => agent.agentId === agentId)
    if (agent?.kind === 'working')
      deviceNotices.show(agent.displayName, text, `${agentId} ${tag}`, () => choose(agentId))
  }
  const watchNews = createNewsWatch((agentId, news) => notifyAway(agentId, news.text, news.key))
  const watchRooms = createRoomWatch((settled: WorkspaceSummary) => {
    if (deviceNotices.wanted) void notifyRoom(settled)
  })
  async function notifyRoom(settled: WorkspaceSummary): Promise<void> {
    const { workspaceId, name, lastMessageSeq } = settled
    let text = '返信が届きました'
    try {
      const newest = workspaceHistory({ workspaceId, limit: 1 })
      await newest.refresh()
      const message = newest.current?.messages.at(-1)
      if (message?.actor.kind !== 'agent') return
      text = `${message.actor.displayName}: ${preview(message.content)}`
    } catch (failure) {
      console.error('Could not read the reply for a notification', failure)
    }
    deviceNotices.show(name, text, `${workspaceId} ${lastMessageSeq}`, () =>
      chooseWorkspace(workspaceId),
    )
  }
  watch(
    () => (known ? liveWorkspaces : undefined),
    (rooms) => rooms && watchRooms(rooms),
  )
  const WAITING_WORDS = '確認を待っています'
  const watchWaiting = createAdditionWatch((agentId) =>
    notifyAway(agentId, WAITING_WORDS, 'waiting'),
  )
  watch(() => unread.current?.waiting, watchWaiting)
  const watchBlocked = createAdditionWatch((workspaceId) => {
    const name = liveWorkspaces.find((room) => room.workspaceId === workspaceId)?.name
    if (name)
      deviceNotices.show(name, WAITING_WORDS, `${workspaceId} waiting`, () =>
        chooseWorkspace(workspaceId),
      )
  })
  watch(() => reads.waitingRooms.current, watchBlocked)

  async function allowNotices(): Promise<void> {
    if ((await deviceNotices.ask()) === 'granted')
      toast('通知をオンにしました', {
        description: 'Kodama を開いたままにしておくと、ほかの画面を見ている間に届きます。',
        variant: 'success',
      })
    else
      toast('通知はオフのままです', {
        description: 'ブラウザのサイト設定から変更できます。',
      })
  }

  const streamKey = $derived(streamKeyOf(summaries))
  const stream = createAgentEventStream(
    () => streamKey,
    (agentId, event) => {
      live.dispatch(agentId, event)
      watchNews(agentId, live.live(agentId))
      if (
        event.type === 'tool_execution_end' &&
        ['create_agent', 'update_agent_config', 'delete_agent'].includes(event.toolName)
      )
        void refreshRegistry()
      if (agentId !== readable || !operations) return
      if (
        event.type === 'tool_execution_end' &&
        ['task_write', 'schedule_task', 'update_scheduled_task', 'cancel_scheduled_task'].includes(
          event.toolName,
        )
      )
        void readAgain(operations)
    },
    {
      getWorkspaceId: () => routeWorkspaceId,
      onWorkspaceEvent: (event) => {
        if (event.type === 'list') {
          workspaceOverrides = replaceWorkspaceOverrides(
            workspaceOverrides,
            event.workspaces,
            memberProfiles,
          )
          return
        }
        if (event.type === 'work') void blockedReads.refresh()
        if (event.type === 'summary') {
          upsertWorkspace(event.workspace)
          room.applyEvent(event)
          return
        }
        room.applyEvent(event)
      },
    },
  )
  const live = createLiveWorkspace(
    () => rows,
    Date.now,
    (agentId) => {
      void refreshRegistry()
      if (agentId !== currentAgentId) return
      void detailReads.refresh(agentId)
      if (approvals) void readAgain(approvals)
      if (operations) void readAgain(operations)
    },
    () => summaries,
    () => stream.recover(),
    () => tools.current?.mcpTools,
  )
  useMount(() => () => live.dispose())

  const opening = $derived(
    readable && readable === reads.openedAgentId ? reads.transcript.current : undefined,
  )
  const received = $derived(
    reports ? reportHistory : currentAgentId ? live.live(currentAgentId) : emptyLive(),
  )
  const conversation = $derived(received.loaded ? received : (opening?.live ?? received))

  const details = $derived(currentAgentId ? reads.details(currentAgentId) : undefined)
  const agentsNow = $derived(live.agents)
  const current = $derived(agentsNow.find((agent) => agent.agentId === currentAgentId))
  const since = $derived(readable ? live.live(readable).since : undefined)
  let historyRange = $state({ agentId: '', pages: 1 })
  const historyPages = $derived(historyRange.agentId === readable ? historyRange.pages : 1)
  const history = $derived(
    readable && since !== undefined
      ? agentHistory({ agentId: readable, before: since, pages: historyPages })
      : undefined,
  )
  const loadedHistory = held<
    { agentId: string; since: number; live: AgentLive; more: boolean } | undefined
  >(() => {
    if (!readable) return undefined
    if (since === undefined)
      return live.live(readable).loaded
        ? { agentId: readable, since: 0, live: emptyLive(), more: false }
        : undefined
    return history?.current
      ? {
          agentId: readable,
          since,
          live: replayed(history.current.entries),
          more: history.current.more,
        }
      : undefined
  }, undefined)
  const earlier = $derived.by(() => {
    const kept = loadedHistory.current
    const read = history
    if (!read) return undefined
    const page = kept?.agentId === readable ? kept : undefined
    return {
      live: page?.live ?? emptyLive(),
      loading: read.loading,
      error: read.error,
      onretry: () => void readAgain(read),
      onmore:
        page?.more && historyPages < MAX_HISTORY_PAGES
          ? () => {
              historyRange = { agentId: readable ?? '', pages: historyPages + 1 }
            }
          : undefined,
    }
  })
  const running = $derived(currentAgentId ? live.live(currentAgentId).running : false)
  const requestItems = $derived(
    reports
      ? []
      : withEarlier(conversation, earlier?.live).items.filter((item) => item.kind === 'user'),
  )
  const handoffRequestKey = $derived(
    [...new Set(requestItems.flatMap((item) => item.requestId ?? []))].join('\u0000'),
  )
  const batchHandoffs = createHandoffRequestBatches()
  const handoffBatches = $derived(
    batchHandoffs(currentAgentId ?? '', handoffRequestKey ? handoffRequestKey.split('\u0000') : []),
  )
  const handoffQueries = $derived(
    currentAgentId
      ? handoffQueriesForRequests(
          currentAgentId,
          handoffBatches,
          handoffRevision(conversation),
          handoffsForRequests,
        )
      : [],
  )
  const groupHandoffs = createHandoffGroups()
  const handoffGroups = $derived(
    groupHandoffs(currentAgentId ?? '', handoffBatches, handoffQueries),
  )
  const deletions = $derived(
    [...deletedFiles(conversation)]
      .filter(([, { filename }]) => filename !== undefined)
      .slice(0, MAX_TRACKED_FILES),
  )
  const fileStates = $derived(
    currentAgentId && deletions[0]
      ? filesAvailability({
          agentId: currentAgentId,
          artifactIds: deletions.map(([, { artifactId }]) => artifactId),
          lastStep: lastFileStep(conversation),
        })
      : undefined,
  )

  async function putFileBack({ artifactId, filename }: Required<DeletedFile>): Promise<void> {
    if (!currentAgentId) return
    const states = fileStates
    try {
      await answerWithin(restoreFile({ agentId: currentAgentId, artifactId }))
      toast(`「${filename}」を元に戻しました`, { variant: 'success' })
    } catch (failure) {
      toastFailure(
        {
          refused: 'ファイルを元に戻せませんでした',
          unknown: 'ファイルを元に戻せたか分かりません',
        },
        failure,
      )
    }
    if (states) await readAgain(states)
  }
  const stopped = $derived(unansweredInput(conversation))
  const retryAvailable = $derived(
    !stopped?.handoffRewrite || canRetryRewrite(stopped.requestId, handoffBatches, handoffQueries),
  )
  const refusal = $derived(sendRefusal(selected))
  const recovery = $derived.by(() => {
    const agent = selected
    const move =
      agent && movesOf(agent, undefined).find((each) => each === 'resume' || each === 'restore')
    return move && { label: MOVE_WORDS[move], run: () => reportMove(agent, move, agentChanged) }
  })

  type Edit = { provider: string; modelId: string; tools: AgentTool[] }
  const editors = new SvelteMap<string, ReturnType<typeof createSettingsEditor<Edit>>>()
  const editing = $derived(currentAgentId ? editors.get(currentAgentId) : undefined)
  const stored = $derived(
    details?.current && tools.current
      ? versionOf(details.current, tools.current, selected?.kind === 'working')
      : undefined,
  )
  const draft = $derived(editing?.draft ?? stored?.edit)
  const saved = $derived(editing?.base.edit ?? stored?.edit)

  function versionOf(
    { config, mcpServers }: Awaited<ReturnType<typeof agentDetails>>,
    available: AgentCatalog,
    working: boolean,
  ): { version: number; edit: Edit } {
    return {
      version: config.version,
      edit: {
        provider: config.settings.model.provider,
        modelId: config.settings.model.modelId,
        tools: working ? toolRows(available, config.settings, mcpServers) : [],
      },
    }
  }

  watch(
    () => summaries,
    (currentSummaries) => {
      for (const row of currentSummaries) {
        if (isListed(row)) continue
        editors.get(row.agentId)?.retire()
        editors.delete(row.agentId)
      }
    },
  )

  useInterval(
    () => {
      void refreshRegistry()
      if (reports) void readAgain(reports)
      if (approvals) void readAgain(approvals)
      if (operations) void readAgain(operations)
    },
    () => REGISTRY_REFRESH_MS,
  )

  const readsFailed = $derived(
    Boolean(
      details?.error ||
      tools.error ||
      reports?.error ||
      approvals?.error ||
      operations?.error ||
      memory?.error,
    ),
  )
  function retryFailedReads(): void {
    if (currentAgentId && details?.error) void detailReads.refresh(currentAgentId)
    if (tools.error) void catalogReads.refresh()
    for (const read of [reports, approvals, operations, memory])
      if (read?.error && !read.loading) void readAgain(read)
  }
  useInterval(
    () => {
      if (!document.hidden) retryFailedReads()
    },
    () => (readsFailed ? FAILED_READ_RETRY_MS : null),
  )

  const changing = $derived(
    summaries.filter((agent) => agent.status === 'provisioning' || agent.status === 'pausing'),
  )
  async function checkTransitions(): Promise<void> {
    const settled = await Promise.all(
      changing.map(async ({ agentId, status }) => {
        const state = agentState(agentId)
        await readAgain(state)
        return state.current !== undefined && state.current.status !== status
      }),
    )
    if (settled.includes(true)) void registryReads.refresh()
  }
  useInterval(
    () => {
      if (!document.hidden) void checkTransitions()
    },
    () => (changing.length > 0 ? TRANSITION_REFRESH_MS : null),
  )

  const applies = createApplyGate(async (agentId) => {
    const versions = agentState(agentId)
    await versions.refresh()
    return await versions
  })

  watch(
    () => ({
      loaded: details?.current,
      available: tools.current,
      agentId: currentAgentId,
      working: selected?.kind === 'working',
    }),
    ({ loaded, available, agentId, working }) => {
      if (!loaded || !available || !agentId) return
      const first = versionOf(loaded, available, working)
      const existing = editors.get(agentId)
      if (existing) {
        existing.loaded(first)
        return
      }
      editors.set(
        agentId,
        createSettingsEditor<Edit>(
          first,
          sameEdit,
          rebaseEdit,
          async (expectedVersion, edit, requestId) => {
            const result = await answerWithin(
              saveSettings({ agentId, requestId, expectedVersion, ...edit }),
            )
            if (result === 'conflict') return result
            if (result === 'invalid-assignment') {
              toast('MCP ツールの割り当てが無効です', {
                description: '無効な選択を解除するか、ツールを再度割り当ててください。',
                variant: 'destructive',
              })
              return 'rejected'
            }
            if (result === 'rejected') {
              toast('設定を保存できませんでした', { variant: 'destructive' })
              return result
            }
            const applyFailed =
              result.apply.state === 'failed' && result.apply.appliedVersion < result.version
            applies.saved(agentId, result.version, applyFailed)
            onsettingssaved()
            if (applyFailed) toast('設定を反映できませんでした', { variant: 'destructive' })
            void detailReads.refresh(agentId)
            return { version: result.version, result: applyFailed ? 'unapplied' : 'saved' }
          },
          async () => {
            const query = agentDetails(agentId)
            await detailReads.refresh(agentId)
            return versionOf(await query, available, working)
          },
          (error) =>
            toastFailure(
              { refused: '設定を保存できませんでした', unknown: '設定を保存できたか分かりません' },
              error,
            ),
          SAVE_DELAY_MS,
        ),
      )
    },
  )

  function change(edit: Edit): void {
    if (editing && tools.current && isSavable(tools.current, edit)) editing.change(edit)
  }

  beforeNavigate((navigation) => {
    for (const editor of editors.values()) editor.flush()
    if (Array.from(editors.values()).some((editor) => editor.unsaved)) {
      if (navigation.type === 'leave') navigation.cancel()
      else if (
        (navigation.willUnload ||
          !(
            navigation.to?.route.id === '/(workspace)' ||
            navigation.to?.route.id?.startsWith('/(workspace)/')
          )) &&
        !window.confirm('未保存の設定があります。保存せずに移動しますか？')
      )
        navigation.cancel()
    }
  })

  afterNavigate(({ from, to }) => {
    loadWorkspacePins()
    const workspaceId = to?.params?.workspaceId
    if (workspaceId !== undefined) room.select(workspaceId)
    if (from?.route.id === '/(workspace)/reviews' && !reviewing) {
      const { filter, repo } = parseReviewView(from.url.searchParams)
      reviewList = { ...reviewList, filter, repo }
    }
    if (from?.route.id === '/(workspace)/reviews' && !reviewing && phone.current) {
      workspacePane = 'list'
    } else if (workspaceId !== undefined || from?.params?.workspaceId !== undefined) {
      workspacePane = 'conversation'
    }
    if (!from || parseSettingsHash(from.url.hash) === undefined) return
    if (!to || parseSettingsHash(to.url.hash) !== undefined) return
    void refreshRegistry()
    void catalogReads.refresh()
    if (currentAgentId) reloads.reload(currentAgentId)
    else void seedReads.refresh()
  })

  export function credentialsChanged(): void {
    void catalogReads.refresh()
    if (!mainAgentId) void seedReads.refresh()
  }

  let transcript = $state<Transcript>()
  let creatingFirst = $state(false)

  export function firstAgentReady(): boolean {
    return Boolean(registry.current && !mainAgentId && firstAgent.current?.length === 0)
  }

  export async function createFirst(): Promise<void> {
    if (creatingFirst) return
    creatingFirst = true
    try {
      await answerWithin(createFirstAgent())
    } catch (error) {
      toastFailure(
        {
          refused: 'エージェントを作成できませんでした',
          unknown: 'エージェントを作成できたか分かりません',
        },
        error,
      )
      void seedReads.refresh()
    } finally {
      creatingFirst = false
    }
  }

  const reloads = createSettingsReload(
    async (agentId) => {
      const query = agentDetails(agentId)
      await detailReads.refresh(agentId)
      if (query.error) throw query.error
    },
    () => currentAgentId,
    (error) =>
      toast('最新の設定を読み込めませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      }),
  )
  useMount(() => () => reloads.dispose())

  const detailVersion = $derived(details?.current?.config.version)
  watch(
    () =>
      selected && detailVersion !== undefined && detailVersion < selected.desiredVersion
        ? selected.agentId
        : undefined,
    (id) => {
      if (id) reloads.reload(id)
    },
  )

  export function observedAgents(): readonly AgentSummary[] {
    return summaries
  }

  export function registryChanged(): void {
    void refreshRegistry()
  }

  export function configChanged(agentId: string): void {
    reloads.reload(agentId)
  }

  async function agentChanged(agentId: string): Promise<void> {
    await Promise.all([refreshRegistry(), refreshAgentReads(agentId)])
    if (!registry.current?.agents.some((agent) => agent.agentId === agentId)) {
      throw new Error('エージェント一覧を更新できませんでした')
    }
    if (agentId === currentAgentId) {
      void detailReads.refresh(agentId)
      if (approvals) void readAgain(approvals)
      if (operations) void readAgain(operations)
    }
  }

  async function openSettings(route: SettingsRoute = {}): Promise<void> {
    await Promise.all(Array.from(editors.values(), (editor) => editor.settle()))
    const hash = settingsHash(route)
    await goto(
      page.route.id === '/(workspace)/agents/[id]' && page.params.id
        ? resolve(`/(workspace)/agents/[id]${hash}`, { id: page.params.id })
        : resolve(hash),
      {
        reset: false,
        state: { settingsOpened: true },
        persistState: true,
      },
    )
  }

  function choose(agentId: string | undefined): void {
    editing?.flush()
    if (!agentId) return
    void goto(resolve('/(workspace)/agents/[id]', { id: encodeAgentId(agentId) }), { reset: false })
  }

  function chooseWorkspace(workspaceId: string | undefined): void {
    editing?.flush()
    if (!workspaceId) return
    workspacePane = 'conversation'
    void goto(resolve('/(workspace)/workspaces/[workspaceId]', { workspaceId }), { reset: false })
  }

  function workspaceCreated(workspace: WorkspaceView): void {
    upsertWorkspace(workspace)
    chooseWorkspace(workspace.workspaceId)
  }

  function chooseProvider(next: string): void {
    if (tools.current && editing)
      change({
        ...editing.draft,
        provider: next,
        modelId: modelFor(tools.current, next, editing.draft.modelId),
      })
  }

  const composerState = createWorkspaceComposer({
    getCurrentAgentId: () => currentAgentId,
    nameOf: (agentId) => summaries.find((agent) => agent.agentId === agentId)?.displayName,
    live,
    beforeSend: async (agentId) => {
      const summary = () => summaries.find((agent) => agent.agentId === agentId)
      const editor = editors.get(agentId)
      const shown = editor?.base.version ?? summary()?.desiredVersion
      if (shown === undefined) return 'unsaved'
      const settled = await editor?.settle()
      if (settled !== undefined && settled !== 'saved') return settled
      return applies.applied(agentId, shown, summary())
    },
    onStale: (agentId) => {
      reloads.reload(agentId)
      void catalogReads.refresh()
    },
    onFailed: () => void refreshRegistry(),
  })

  let starterPicks = $state(0)

  function startWith(text: string): void {
    composerState.setDraft(text)
    starterPicks += 1
  }

  let askedDirectly = $state<string>()

  function askDirectly(agentId: string, request: string, files: readonly DraftFile[]): void {
    composerState.addToDraft(agentId, request, files)
    askedDirectly = agentId
    choose(agentId)
  }

  let choosingModel = $state<string>()

  async function chooseModelOf(agentId: string): Promise<void> {
    await goto(resolve('/(workspace)/agents/[id]', { id: encodeAgentId(agentId) }), {
      reset: false,
    })
    choosingModel = agentId
  }

  watch(
    () => ({
      left: choosingModel !== undefined && choosingModel !== currentAgentId,
      ready: choosingModel !== undefined && editing !== undefined && workspaceView !== undefined,
    }),
    ({ left, ready }) => {
      if (!left && !ready) return
      queueMicrotask(() => (choosingModel = undefined))
      if (!left) workspaceView?.chooseModel()
    },
  )

  const attentionCount = $derived(
    rows.filter((row) => row.awaitingReply || (row.unread ?? 0) > 0).length + blockedRooms.length,
  )
  const title = $derived(
    [
      attentionCount > 0 && `(${attentionCount})`,
      routeWorkspaceId === undefined
        ? current && current.displayName !== 'Kodama' && `${current.displayName} -`
        : routeWorkspaceName && `${routeWorkspaceName} -`,
      'Kodama',
    ]
      .filter(Boolean)
      .join(' '),
  )

  let dmComposer: ReturnType<typeof Composer> | undefined

  function requestRewrite(
    item: HandoffView,
    selectedWorkspaceId: string | undefined,
    destination: string | undefined,
  ): void {
    if (!composerState.draft && !composerState.attachments.length) {
      const target = destination ? `「${destination}」への` : 'この'
      composerState.setDraft(
        `${target}依頼文を書き直して、投稿せずにもう一度提案してください。\n元の依頼：${item.requestText}\n変更点：`,
        {
          handoffKey: item.handoffKey,
          expectedRevision: item.revision,
          ...(selectedWorkspaceId && { selectedWorkspaceId }),
        },
      )
    }
    dmComposer?.focusField()
  }

  async function decide({
    approvalId,
    decision,
    scope,
    selected: indices,
    agentPermissions,
    agentAvatar,
  }: ResolveDeferredCallRequest): Promise<void> {
    if (!currentAgentId || selected?.status !== 'active') return
    const page = approvals
    try {
      const result = await answerWithin(
        resolveApproval({
          agentId: currentAgentId,
          approvalId,
          decision,
          ...(indices && { selected: indices }),
          ...(agentPermissions && { agentPermissions }),
          ...(agentAvatar && { agentAvatar }),
          ...(scope && { scope }),
        }),
      )
      if (page) void readAgain(page)
      void refreshRegistry()
      if (result.state === 'expired') toast('期限切れのため操作は反映されませんでした')
      else if (result.state !== (decision === 'approve' ? 'approved' : 'denied'))
        toast(result.state === 'approved' ? 'すでに承認されています' : 'すでに拒否されています')
    } catch (error) {
      if (page) void readAgain(page)
      void refreshRegistry()
      toastFailure(
        {
          refused: '承認・拒否を反映できませんでした',
          unknown: '承認・拒否を反映できたか分かりません',
        },
        error,
      )
    }
  }

  const runningLabel = $derived(current?.latest)
  const activity = $derived(
    readable
      ? workActivity({
          live: withEarlier(live.live(readable), earlier?.live),
          agents: summaries,
          notifications: operations?.current?.notifications ?? [],
          progress: operations?.current?.progress ?? [],
          tasks: operations?.current?.tasks ?? [],
          approvals: pendingApprovals,
          decisions: approvals?.current?.decisions,
          mcpTools: tools.current?.mcpTools,
          runningLabel,
        })
      : [],
  )

  const RESERVATION_WORDS: Record<
    ReservationMove,
    { done?: string; refused: string; unknown: string }
  > = {
    pause: {
      refused: '予約を停止できませんでした',
      unknown: '予約を停止できたか分かりません',
    },
    resume: {
      refused: '予約を再開できませんでした',
      unknown: '予約を再開できたか分かりません',
    },
    cancel: {
      done: '予約を取り消しました',
      refused: '予約を取り消せませんでした',
      unknown: '予約を取り消せたか分かりません',
    },
  }

  async function putReservationBack(
    agentId: string,
    { taskId, undo }: Pick<CancelledReservation, 'taskId' | 'undo'>,
  ): Promise<void> {
    try {
      const { status } = await answerWithin(manageReservation({ agentId, taskId, operation: undo }))
      if (status === 'updated') toast('予約を元に戻しました', { variant: 'success' })
      else toast('この予約はもう元に戻せません')
    } catch (failure) {
      toastFailure(
        { refused: '予約を元に戻せませんでした', unknown: '予約を元に戻せたか分かりません' },
        failure,
      )
    }
  }

  async function moveReservation(
    agentId: string,
    taskId: string,
    operation: ReservationMove,
  ): Promise<void> {
    const words = RESERVATION_WORDS[operation]
    const task = operationsNow?.tasks.find((row) => row.taskId === taskId)
    try {
      const { status } = await answerWithin(manageReservation({ agentId, taskId, operation }))
      const undo = status === 'cancelled' && task && undoOfCancel(task, Date.now())
      if (undo && words.done)
        toast(words.done, {
          description: taskLabel(task),
          action: {
            label: '元に戻す',
            onclick: () => void putReservationBack(agentId, { taskId, undo }),
          },
        })
      else if (status !== 'updated' && status !== 'cancelled')
        toast('この予約はすでに終わっています')
      else if (words.done) toast(words.done, { variant: 'success' })
    } catch (failure) {
      toastFailure({ refused: words.refused, unknown: words.unknown }, failure)
    }
  }

  const profile = $derived({
    agent: current
      ? {
          displayName: current.displayName,
          agentId: current.agentId,
          status: current.status,
          avatar: current.avatar,
        }
      : {
          agentId: currentAgentId ?? '',
          displayName: '',
          status: 'live' as const,
          avatar: { ...DEDICATED_IDENTITY, pose: 'idle' as const },
        },
    tasks: operationsNow?.tasks ?? [],
    operationsState: !readable
      ? ('unsupported' as const)
      : operations?.error
        ? ('error' as const)
        : operationsNow
          ? ('ready' as const)
          : ('loading' as const),
    retryOperations: () => {
      if (operations) void readAgain(operations)
    },
    onmemoryopen: () => {
      viewingMemory = true
      return () => {
        viewingMemory = false
      }
    },
    memoryState: memory?.error
      ? ('error' as const)
      : memoryPage
        ? ('ready' as const)
        : ('loading' as const),
    retryMemory: () => {
      if (memory) void readAgain(memory)
    },
    moreMemories: memoryPage?.moreMemories ?? false,
    onmorememories:
      memoryPages < MAX_MEMORY_PAGES
        ? () => {
            memoryRange = { agentId: readable ?? '', pages: memoryPages + 1 }
          }
        : undefined,
    onrevise: readable ? (revision: MemoryRevision) => revise(readable, revision) : undefined,
    onforget: readable ? (memoryId: string) => forget(readable, memoryId) : undefined,
    providers: tools.current && saved ? providerOptions(tools.current, saved.provider) : [],
    models: tools.current && draft ? modelOptions(tools.current, draft.provider, saved) : [],
    activity,
    memories: memoryPage?.memories ?? [],
    disabled: !editing || reloads.locked(currentAgentId),
    modelUnavailable: Boolean(tools.current && editing && !isSavable(tools.current, editing.draft)),
    saveConflict: editing?.conflict ?? false,
    retrySave: editing?.retryNeeded ? () => editing?.retry() : undefined,
    onresolveconflict: (keep: boolean) => editing?.resolve(keep),
    onallownotices: deviceNotices.askable ? () => void allowNotices() : undefined,
    onmanagetask: readable
      ? (taskId: string, operation: ReservationMove) => moveReservation(readable, taskId, operation)
      : undefined,
    onrename: currentAgentId
      ? (displayName: string) => reportRename(currentAgentId, { displayName }, agentChanged)
      : undefined,
  })
</script>

{#snippet workspaceSidebar()}
  <Sidebar
    bind:view={sidebarView}
    agents={agentsNow}
    {mainAgentId}
    account={{ name: registry.current?.operator.email ?? '' }}
    currentAgentId={undefined}
    currentWorkspaceId={routeWorkspaceId}
    linkAgents
    onselect={choose}
    onreviews={openReviews}
    onselectworkspace={chooseWorkspace}
    oncreateworkspace={() => (createWorkspaceOpen = true)}
    ontoggleworkspacepin={toggleWorkspacePin}
    onsettings={(agentId) => void openSettings(agentId ? { section: 'agents', agentId } : {})}
    {summaries}
    onchanged={agentChanged}
    workspaces={sidebarWorkspaces}
    mobile={phone.current}
    now={clock.current}
    class={phone.current ? 'h-full w-full' : 'h-full'}
  />
{/snippet}

{#snippet composer(mobile: boolean)}
  <Composer
    bind:this={dmComposer}
    bind:value={() => composerState.draft, composerState.setDraft}
    bind:attachments={() => composerState.attachments, composerState.setAttachments}
    agentName={current?.displayName ?? ''}
    running={running || composerState.uploading}
    starting={composerState.starting}
    queue={composerState.queue}
    {mobile}
    focusFirst={askedDirectly !== undefined && askedDirectly === currentAgentId}
    focusToken={currentAgentId ? `${currentAgentId}:${starterPicks}` : ''}
    unavailable={refusal}
    {recovery}
    failed={composerState.failed}
    onretry={(requestId) => void composerState.retry(requestId)}
    onreselect={composerState.reselect}
    ondiscard={composerState.discard}
    unsent={composerState.unsent}
    onsendunsent={composerState.sendUnsent}
    onrestoreunsent={composerState.restoreUnsent}
    ondropunsent={composerState.dropUnsent}
    onsend={(text, files) => void composerState.sendDraft(text, 'steer', files)}
    onqueue={(text, files) => void composerState.sendDraft(text, 'followUp', files)}
    oncancel={() => void composerState.cancel()}
  />
{/snippet}

<svelte:head>
  <title>{title}</title>
</svelte:head>

<svelte:window onpagehide={composerState.caughtUp} />

{#if reviewing}
  <ReviewsPage
    bind:list={reviewList}
    bind:saveState={reviewSave}
    onchat={openChat}
    onopencredentials={() => void openSettings({ section: 'credentials' })}
    catalog={tools.current}
    catalogError={Boolean(tools.error)}
    onretrycatalog={() => void catalogReads.refresh()}
  />
{:else if registry.error && !registry.current}
  <WorkspaceEmptyStates
    mode="connection-error"
    onretryregistry={() => void refreshRegistry()}
    onretryseed={() => void seedReads.refresh()}
    oncreatefirst={() => void createFirst()}
    onopencredentials={() => void openSettings({ section: 'credentials' })}
  />
{:else if known && !mainAgentId && routeAgentId === undefined && routeWorkspaceId === undefined}
  <WorkspaceEmptyStates
    mode={hasWorkingAgent ? 'choose-main' : 'onboarding'}
    missingProviders={firstAgent.current}
    seedError={Boolean(firstAgent.error)}
    {creatingFirst}
    onretryregistry={() => void refreshRegistry()}
    onretryseed={() => void seedReads.refresh()}
    oncreatefirst={() => void createFirst()}
    onopencredentials={() => void openSettings({ section: 'credentials' })}
    onopenmain={() => void openSettings({ section: 'agents' })}
  />
{:else if !known}
  <WorkspaceEmptyStates
    mode="loading"
    onretryregistry={() => void refreshRegistry()}
    onretryseed={() => void seedReads.refresh()}
    oncreatefirst={() => void createFirst()}
    onopencredentials={() => void openSettings({ section: 'credentials' })}
  />
{:else if agentNotFound}
  <WorkspaceEmptyStates
    mode="agent-not-found"
    onretryregistry={() => void refreshRegistry()}
    onretryseed={() => void seedReads.refresh()}
    oncreatefirst={() => void createFirst()}
    onopencredentials={() => void openSettings({ section: 'credentials' })}
    mainMissing={agentRoute.mainMissing}
    onopenmain={() =>
      agentRoute.recovery === 'settings'
        ? void openSettings({ section: 'agents' })
        : choose(mainAgentId)
    }
  />
{:else if routeWorkspaceId !== undefined}
  <div
    class={cn(
      'flex h-dvh w-full overflow-hidden bg-background safe-frame',
      !browser && '**:[time]:invisible',
    )}
  >
    {#if !phone.current || workspacePane === 'list'}
      <div
        class={
          phone.current
            ? 'w-full'
            : page.url.searchParams.get('file') && !workspaceNotFound
              ? 'hidden'
              : 'flex shrink-0'
        }
      >
        {@render workspaceSidebar()}
      </div>
    {/if}
    {#if !phone.current || workspacePane === 'conversation'}
      {#if workspaceNotFound}
        <main class="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <p class="text-sm text-muted-foreground">ワークスペースが見つかりません。</p>
          <Button variant="secondary" onclick={() => choose(mainAgentId)}>
            メインエージェントへ
          </Button>
        </main>
      {:else}
        {#key routeWorkspaceId}
          <WorkspaceRoom
            workspaceId={routeWorkspaceId}
            name={routeWorkspaceName}
            {room}
            agents={summaries}
            {mainAgentId}
            disconnected={
              stream.disconnected &&
              routeWorkspaceId !== undefined &&
              !stream.hasSnapshot(routeWorkspaceId)
            }
            onback={() => (workspacePane = 'list')}
            onupdated={() => void refreshRegistry()}
            onreload={stream.reopen}
            ondirect={askDirectly}
            onchoosemodel={(agentId) => void chooseModelOf(agentId)}
            onagentchanged={agentChanged}
          />
        {/key}
      {/if}
    {/if}
  </div>
{:else}
  <Workspace
    bind:this={workspaceView}
    bind:sidebarView
    bind:pane={workspacePane}
    agents={agentsNow}
    {mainAgentId}
    account={{ name: known?.operator.email ?? '' }}
    bind:currentAgentId={() => currentAgentId, choose}
    linkAgents
    {profile}
    bind:provider={() => draft?.provider ?? '', chooseProvider}
    bind:model={
      () => draft?.modelId ?? '',
      (modelId) => {
        if (editing) change({ ...editing.draft, modelId })
      }
    }
    bind:tools={
      () => refreshMcpLabels(draft?.tools ?? [], details?.current?.mcpServers),
      (next) => {
        if (editing) change({ ...editing.draft, tools: next })
      }
    }
    {composer}
    onreviews={openReviews}
    peek={running && composerState.draft.trim() !== ''}
    flights={live.flights}
    onland={live.land}
    onseekhistory={() => transcript?.renderAll()}
    onreading={(id) => (reading = id)}
    onsettings={(agentId) => void openSettings(agentId ? { section: 'agents', agentId } : {})}
    agentSummaries={summaries}
    onagentchanged={agentChanged}
    workspaces={sidebarWorkspaces}
    onselectworkspace={chooseWorkspace}
    oncreateworkspace={() => (createWorkspaceOpen = true)}
    ontoggleworkspacepin={toggleWorkspacePin}
  >
    {#if currentAgentId}
      {#if currentAgentId === mainAgentId}
        <WaitingRooms rooms={waitingRooms} blocked={blockedRooms} onselect={chooseWorkspace} />
      {/if}
      {#snippet handoffs(requestId: string)}
        {const items = $derived(handoffGroups.get(requestId))}
        {#if items?.length}
          <HandoffCards
            agentId={currentAgentId}
            {requestId}
            {items}
            workspaces={liveWorkspaces}
            agents={summaries}
            onrewrite={currentAgentId === mainAgentId && !refusal ? requestRewrite : undefined}
            onchanged={async () => {
              await Promise.allSettled(handoffQueries.map((query) => query.refresh()))
            }}
          />
        {/if}
      {/snippet}
      <Transcript
        bind:this={transcript}
        live={conversation}
        settled={received.loaded}
        onreload={reports ? () => void readAgain(reports) : stream.reopen}
        prose={opening?.prose}
        earlier={reports ? undefined : earlier}
        loadArtifact={downloadArtifact}
        {previewOffice}
        agents={rows}
        agentId={currentAgentId}
        {handoffs}
        optimistic={composerState.transcriptOptimistic}
        approvals={pendingApprovals}
        decisions={approvalPage?.decisions}
        mcpTools={tools.current?.mcpTools}
        readOnly={selected?.status !== 'active'}
        onresolve={decide}
        onchoosemodel={() => workspaceView?.chooseModel()}
        onopenagent={choose}
        {summaries}
        onundo={(change) => reportUndo(change, agentChanged)}
        files={fileStates?.current}
        onrestore={putFileBack}
        reservations={operationsNow?.tasks}
        onreserve={
          currentAgentId
            ? (reservation) => putReservationBack(currentAgentId, reservation)
            : undefined
        }
        starters={!readable ? [] : readable === mainAgentId ? STARTERS : STARTERS.slice(0, 1)}
        onstart={startWith}
        onretry={
          retryAvailable && composerState.failed.length === 0
            ? (message) => void composerState.resend(message)
            : undefined
        }
      />
      {#if reports?.current && !reports.error && reportHistory.items.length === 0}
        <p class="text-sm text-muted-foreground">記憶を整理すると、ここに結果が表示されます。</p>
      {/if}
      {#if approvalPage?.nextCursor}
        <p class="mt-3 text-sm text-muted-foreground">
          ほかにも承認待ちの操作があります。表示中の操作に応答すると続きが表示されます。
        </p>
      {/if}
      <WorkspaceStatusCallouts
        disconnected={Boolean(stream.disconnected && readable && !stream.hasSnapshot(readable))}
        settingsError={Boolean(details?.error || tools.error)}
        approvalsError={approvals?.error}
        reportsError={reports?.error}
        onreload={retryFailedReads}
      />
    {/if}
  </Workspace>
{/if}
<WorkspaceCreateDialog
  bind:open={createWorkspaceOpen}
  agents={summaries}
  {mainAgentId}
  oncreated={workspaceCreated}
/>
<Toaster />
