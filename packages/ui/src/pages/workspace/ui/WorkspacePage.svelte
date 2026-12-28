<script lang="ts">
  import { browser } from '$app/env'
  import { afterNavigate, beforeNavigate, goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import { untrack } from 'svelte'
  import { MediaQuery, SvelteMap, SvelteSet } from 'svelte/reactivity'
  import { DEDICATED_IDENTITY, isListed, isReadable, mainAgentOf } from '#entities/agent/index.js'
  import { Composer } from '#features/compose-message/index.js'
  import { reportRename } from '#features/manage-agent/index.js'
  import { refreshAgentReads } from '#features/manage-agent/model/reads.js'
  import { formatFailureReason, isRefused } from '#shared/api/failure.js'
  import { createQueryRefresh } from '#shared/api/query-refresh.js'
  import { readAgain } from '#shared/api/read-again.js'
  import {
    parseSettingsHash,
    settingsHash,
    type SettingsRoute,
  } from '#shared/config/settings-route.js'
  import { encodeAgentId } from '#shared/lib/agent-id-url.js'
  import { useInterval, useMount, useTimeout, watch } from '#shared/lib/effects/index.js'
  import { held } from '#shared/lib/held.svelte.js'
  import { createMinuteClock } from '#shared/lib/minute-clock.svelte.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import { toast, Toaster } from '#shared/ui/toast/index.js'
  import { Sidebar, type SidebarView } from '#widgets/agent-sidebar/index.js'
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
    previewOffice,
    handoffsForRequests,
    readNotifications,
    reviseMemory,
    resolveApproval,
    saveSettings,
  } from '../api/workspace.remote.js'
  import { workActivity } from '../model/activity.js'
  import { resolveAgentRoute } from '../model/agent-route.js'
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
  import { createAgentEventStream } from '../model/event-stream.svelte.js'
  import {
    canRetryRewrite,
    createHandoffGroups,
    handoffQueriesForRequests,
  } from '../model/handoff-requests.js'
  import { createLiveWorkspace } from '../model/live.svelte.js'
  import { createApplyGate } from '../model/outbox.js'
  import { createSettingsReload } from '../model/reload.svelte.js'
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
  import Transcript from './Transcript.svelte'
  import Workspace from './Workspace.svelte'
  import WorkspaceCreateDialog from './WorkspaceCreateDialog.svelte'
  import WorkspaceEmptyStates from './WorkspaceEmptyStates.svelte'
  import WorkspaceRoom from './WorkspaceRoom.svelte'
  import WorkspaceStatusCallouts from './WorkspaceStatusCallouts.svelte'
  import type { AgentTool, MemoryRevision, ReservationMove } from '#widgets/profile-panel/index.js'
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
    return registryReads.refresh()
  }

  async function refreshAgents(): Promise<AgentSummary[]> {
    await refreshRegistry()
    if (registry.error) throw registry.error
    return registry.current?.agents ?? []
  }

  const phone = new MediaQuery('(width < 64rem)', false)
  const clock = createMinuteClock()
  let sidebarView = $state<SidebarView>({ top: 0, limits: {} })
  let workspacePane = $state<'list' | 'conversation'>('conversation')
  let workspaceOverrides = $state<Record<string, WorkspaceSummary>>({})
  let pinnedWorkspaces = $state<Record<string, boolean>>({})
  let createWorkspaceOpen = $state(false)
  let waitingOpen = $state(false)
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
  const waitingRooms = $derived(waitingWorkspacesFromSummaries(liveWorkspaces))
  const waitingWorking = $derived(waitingRooms.filter((workspace) => workspace.working).length)
  const waitingUnread = $derived(
    waitingRooms.reduce((total, workspace) => total + workspace.unreadCount, 0),
  )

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
      updatedAt: new Date(workspace.updatedAt).toISOString(),
      members: workspace.members,
      pinned: pinnedWorkspaces[workspace.workspaceId] === true,
    })),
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
  const currentAgentId = $derived(
    routeWorkspaceId !== undefined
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

  async function revise(agentId: string, revision: MemoryRevision): Promise<boolean> {
    let saved = false
    try {
      saved = await reviseMemory({ agentId, ...revision })
      toast(saved ? '記憶を直しました' : 'この記憶はもうありません', {
        variant: saved ? 'success' : 'destructive',
        duration: 4000,
      })
    } catch (failure) {
      toast(isRefused(failure) ? '記憶を直せませんでした' : '記憶を直せたか分かりません', {
        description: formatFailureReason(failure),
        variant: 'destructive',
      })
    }
    if (memory && readable === agentId) await readAgain(memory)
    return saved
  }

  async function forget(agentId: string, memoryId: string): Promise<void> {
    try {
      await forgetMemory({ agentId, memoryId })
      toast('記憶を削除しました', { variant: 'success' })
    } catch (failure) {
      toast(isRefused(failure) ? '記憶を削除できませんでした' : '記憶を削除できたか分かりません', {
        description: formatFailureReason(failure),
        variant: 'destructive',
      })
    }
    if (memory && readable === agentId) await readAgain(memory)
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

  const streamKey = $derived(streamKeyOf(summaries))
  const stream = createAgentEventStream(
    () => streamKey,
    (agentId, event) => {
      live.dispatch(agentId, event)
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
  >(
    () =>
      readable && since !== undefined && history?.current
        ? {
            agentId: readable,
            since,
            live: replayed(history.current.entries),
            more: history.current.more,
          }
        : undefined,
    undefined,
  )
  const earlier = $derived.by(() => {
    const read = history
    if (!read) return undefined
    const kept = loadedHistory.current
    const page = kept?.agentId === readable && kept?.since === since ? kept : undefined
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
  const handoffRequestIds = $derived(
    handoffRequestKey.length === 0 ? [] : handoffRequestKey.split('\u0000'),
  )
  const handoffRevision = $derived(conversation.items.length * 1000 + (running ? 1 : 0))
  const handoffQueries = $derived(
    currentAgentId
      ? handoffQueriesForRequests(
          currentAgentId,
          handoffRequestIds,
          handoffRevision,
          handoffsForRequests,
        )
      : [],
  )
  const groupHandoffs = createHandoffGroups()
  const handoffGroups = $derived(
    groupHandoffs(currentAgentId ?? '', handoffRequestIds, handoffQueries),
  )
  const stopped = $derived(unansweredInput(conversation))
  const retryAvailable = $derived(
    !stopped?.handoffRewrite ||
      canRetryRewrite(stopped.requestId, handoffRequestIds, handoffQueries),
  )
  const refusal = $derived(sendRefusal(selected))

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
            const result = await saveSettings({ agentId, requestId, expectedVersion, ...edit })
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
            toast('設定を保存できませんでした', {
              description: formatFailureReason(error),
              variant: 'destructive',
            }),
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
    if (workspaceId !== undefined) {
      room.select(workspaceId)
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
      await createFirstAgent()
    } catch (error) {
      toast(
        isRefused(error)
          ? 'エージェントを作成できませんでした'
          : 'エージェントを作成できたか分かりません',
        {
          description: formatFailureReason(error),
          variant: 'destructive',
        },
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

  function askDirectly(agentId: string, request: string): void {
    composerState.addToDraft(agentId, request)
    askedDirectly = agentId
    choose(agentId)
  }

  const attentionCount = $derived(
    rows.filter((row) => row.awaitingReply || (row.unread ?? 0) > 0).length,
  )
  const title = $derived(
    [
      attentionCount > 0 && `(${attentionCount})`,
      current && current.displayName !== 'Kodama' && `${current.displayName} ·`,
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
      const result = await resolveApproval({
        agentId: currentAgentId,
        approvalId,
        decision,
        ...(indices && { selected: indices }),
        ...(agentPermissions && { agentPermissions }),
        ...(agentAvatar && { agentAvatar }),
        ...(scope && { scope }),
      })
      if (page) void readAgain(page)
      void refreshRegistry()
      if (result.state === 'expired') toast('期限切れのため操作は反映されませんでした')
      else if (result.state !== (decision === 'approve' ? 'approved' : 'denied'))
        toast(result.state === 'approved' ? 'すでに承認されています' : 'すでに拒否されています')
    } catch (error) {
      if (page) void readAgain(page)
      void refreshRegistry()
      toast(
        isRefused(error)
          ? '承認・拒否を反映できませんでした'
          : '承認・拒否を反映できたか分かりません',
        {
          description: formatFailureReason(error),
          variant: 'destructive',
        },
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
    { done: string; refused: string; unknown: string }
  > = {
    pause: {
      done: '予約を停止しました',
      refused: '予約を停止できませんでした',
      unknown: '予約を停止できたか分かりません',
    },
    resume: {
      done: '予約を再開しました',
      refused: '予約を再開できませんでした',
      unknown: '予約を再開できたか分かりません',
    },
    cancel: {
      done: '予約を取り消しました',
      refused: '予約を取り消せませんでした',
      unknown: '予約を取り消せたか分かりません',
    },
  }

  async function moveReservation(
    agentId: string,
    taskId: string,
    operation: ReservationMove,
  ): Promise<void> {
    const words = RESERVATION_WORDS[operation]
    try {
      const { status } = await manageReservation({ agentId, taskId, operation })
      if (status === 'updated' || status === 'cancelled') toast(words.done, { variant: 'success' })
      else toast('この予約はすでに終わっています')
    } catch (failure) {
      toast(isRefused(failure) ? words.refused : words.unknown, {
        description: formatFailureReason(failure),
        variant: 'destructive',
      })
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

{#if registry.error && !registry.current}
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
      <div class={phone.current ? 'w-full' : 'flex shrink-0'}>
        {@render workspaceSidebar()}
      </div>
    {/if}
    {#if !phone.current || workspacePane === 'conversation'}
      {#if workspaceNotFound}
        <div class="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <p class="text-sm text-muted-foreground">ワークスペースが見つかりません。</p>
          <Button variant="secondary" onclick={() => choose(mainAgentId)}>
            メインエージェントへ
          </Button>
        </div>
      {:else}
        {#key routeWorkspaceId}
          <WorkspaceRoom
            {refreshAgents}
            workspaceId={routeWorkspaceId}
            {room}
            agents={summaries}
            {mainAgentId}
            onback={() => (workspacePane = 'list')}
            onupdated={() => void refreshRegistry()}
            ondirect={askDirectly}
          />
        {/key}
      {/if}
    {/if}
  </div>
{:else}
  <Workspace
    bind:sidebarView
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
      {#if currentAgentId === mainAgentId && (waitingOpen || waitingRooms.length > 0)}
        <div class="mb-2 flex justify-end">
          <Button
            size="sm"
            variant="ghost"
            onclick={() => {
              waitingOpen = !waitingOpen
            }}
          >
            待ち一覧（返信中 {waitingWorking}・未読 {waitingUnread}）
          </Button>
        </div>
        {#if waitingOpen}
          <section
            class="mb-3 max-h-56 overflow-y-auto rounded-2xl border bg-card p-3 text-sm"
            aria-label="待ち一覧"
          >
            {#if waitingRooms.length}
              <ul class="flex flex-col gap-2">
                {#each waitingRooms as workspace (workspace.workspaceId)}
                  <li class="flex items-start justify-between gap-2">
                    <span class="min-w-0">
                      <span class="block font-semibold wrap-break-word">{workspace.name}</span>
                      <span class="mt-1 flex flex-wrap gap-1.5 text-xs text-muted-foreground">
                        {#if workspace.working}<span>返信中</span>{/if}
                        {#if workspace.unreadCount > 0}
                          <span>未読 {workspace.unreadCount}</span>
                        {/if}
                      </span>
                    </span>
                    <button
                      type="button"
                      class="shrink-0 text-primary underline"
                      onclick={() => chooseWorkspace(workspace.workspaceId)}
                    >
                      開く
                    </button>
                  </li>
                {/each}
              </ul>
            {:else}
              <p class="text-muted-foreground">いま待っているワークスペースはありません。</p>
            {/if}
          </section>
        {/if}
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
        onopenagent={choose}
        starters={!readable ? [] : readable === mainAgentId ? STARTERS : STARTERS.slice(0, 1)}
        onstart={startWith}
        onretry={retryAvailable ? (message) => void composerState.resend(message) : undefined}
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
        onreloadreports={() => {
          if (reports) void readAgain(reports)
        }}
        onreloadsettings={() => {
          if (currentAgentId && details?.error) void detailReads.refresh(currentAgentId)
          if (tools.error) void catalogReads.refresh()
        }}
        onreloadapprovals={() => {
          if (approvals) void readAgain(approvals)
        }}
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
