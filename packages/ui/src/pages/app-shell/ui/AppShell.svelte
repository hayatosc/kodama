<script lang="ts">
  import { afterNavigate, beforeNavigate, goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import { tick, untrack } from 'svelte'
  import { MediaQuery, SvelteMap, SvelteSet } from 'svelte/reactivity'
  import { activityOf } from '#entities/activity/index.js'
  import { DEDICATED_IDENTITY, isListed, isReadable, mainAgentOf } from '#entities/agent/index.js'
  import { Composer } from '#features/compose-message/index.js'
  import { reportRename } from '#features/manage-agent/index.js'
  import { refreshAgentReads } from '#features/manage-agent/model/reads.js'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { createQueryRefresh } from '#shared/api/query-refresh.js'
  import { readAgain } from '#shared/api/query-refresh.js'
  import {
    parseSettingsHash,
    settingsHash,
    type SettingsRoute,
  } from '#shared/config/settings-route.js'
  import { encodeAgentId } from '#shared/lib/agent-id-url.js'
  import { useInterval, useMount, useTimeout, watch } from '#shared/lib/effects/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import { toast, Toaster } from '#shared/ui/toast/index.js'
  import { Sidebar } from '#widgets/agent-sidebar/index.js'
  import { createWorkspaceRoomState } from '../../../entities/workspace/model/workspace-state.svelte.js'
  import {
    createWorkspaceReads,
    type InitialReads,
  } from '../../../widgets/app-shell/api/initial-reads.js'
  import {
    agentDetails,
    agentVersions,
    createFirstAgent,
    downloadArtifact,
    earlierHistory,
    handoffsForRequests,
    readNotifications,
    resolveApproval,
    saveSettings,
  } from '../../../widgets/app-shell/api/workspace.remote.js'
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
  } from '../../../widgets/app-shell/model/view-models.js'
  import {
    emptyLive,
    memoryTranscript,
    stoppedInput,
  } from '../../../widgets/chat-transcript/model/transcript.js'
  import Transcript from '../../../widgets/chat-transcript/ui/Transcript.svelte'
  import { resolveAgentRoute } from '../../agent-chat/model/agent-route.js'
  import { createLiveWorkspace } from '../../agent-chat/model/chat-state.svelte.js'
  import { createWorkspaceComposer } from '../../agent-chat/model/composer-state.svelte.js'
  import { createAgentEventStream } from '../../agent-chat/model/event-stream.svelte.js'
  import {
    canRetryRewrite,
    createHandoffGroups,
    createHandoffRequestBatches,
    handoffQueriesForRequests,
    nextHandoffRevisions,
    type HandoffRevisions,
  } from '../../agent-chat/model/handoff-requests.js'
  import { createSettingsReload } from '../../agent-chat/model/reload.svelte.js'
  import { createApplyGate } from '../../agent-chat/model/save-queue.js'
  import { createSettingsEditor } from '../../agent-chat/model/settings-editor.svelte.js'
  import AgentChat from '../../agent-chat/ui/AgentChat.svelte'
  import AgentChatEmptyStates from '../../agent-chat/ui/AgentChatEmptyStates.svelte'
  import AgentChatStatusCallouts from '../../agent-chat/ui/AgentChatStatusCallouts.svelte'
  import HandoffCards from '../../agent-chat/ui/HandoffCards.svelte'
  import { initialReviewList } from '../../reviews/ui/Reviews.svelte'
  import ReviewsPage, { type ReviewSaveState } from '../../reviews/ui/ReviewsPage.svelte'
  import {
    mergeWorkspaceLists,
    replaceWorkspaceOverrides,
    upsertWorkspaceOverride,
    waitingWorkspacesFromSummaries,
  } from '../../workspace/model/workspace-list.js'
  import WorkspaceCreateDialog from '../../workspace/ui/WorkspaceCreateDialog.svelte'
  import WorkspacePage from '../../workspace/ui/WorkspacePage.svelte'
  import type { AgentTool } from '#widgets/profile-panel/index.js'
  import type {
    AgentCatalog,
    AgentSummary,
    HandoffView,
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
  const SAVE_DELAY_MS = 600

  const reads = untrack(() => createWorkspaceReads(initial))
  const { registry, unread, catalog: tools, missingProviders: firstAgent } = reads
  const registryReads = createQueryRefresh<void>(() => registry)
  const unreadReads = createQueryRefresh<void>(() => unread)

  function refreshRegistry(): Promise<void> {
    void unreadReads.refresh()
    return registryReads.refresh()
  }

  async function refreshAgents(): Promise<AgentSummary[]> {
    await refreshRegistry()
    if (registry.error) throw registry.error
    return registry.current?.agents ?? []
  }
  const seedReads = createQueryRefresh<void>(() => firstAgent)
  const catalogReads = createQueryRefresh<void>(() => tools)
  const detailReads = createQueryRefresh(reads.details)

  const phone = new MediaQuery('(width < 64rem)', false)
  let workspacePane = $state<'list' | 'conversation'>('conversation')
  let reviewList = $state(initialReviewList())
  let reviewSave = $state<ReviewSaveState>({ saving: false })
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
    room.select(routeWorkspaceId)
  })

  const known = $derived(registry.current)
  const summaries = $derived(known?.agents ?? [])
  const hasWorkingAgent = $derived(summaries.some((agent) => agent.kind === 'working'))
  const mainAgentId = $derived(mainAgentOf(summaries))
  const rows = $derived(sidebarRows(summaries, unread.current ?? {}, mainAgentId))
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
  const reviewing = $derived(page.route.id === '/(app)/reviews')
  let previousChat: { agentId?: string; workspaceId?: string } = {}
  function openReviews() {
    previousChat = { agentId: currentAgentId, workspaceId: routeWorkspaceId }
    void goto(resolve('/(app)/reviews'))
  }
  function openChat() {
    if (previousChat.workspaceId) chooseWorkspace(previousChat.workspaceId)
    else if (previousChat.agentId) choose(previousChat.agentId)
    else void goto(resolve('/(app)'))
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
        void goto(resolve('/(app)/agents/[id]', { id: encodeAgentId(id) }), {
          replace: true,
          reset: false,
        })
    },
  )
  const selected = $derived(summaries.find((agent) => agent.agentId === currentAgentId))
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
  const readable = $derived(
    selected?.kind === 'working' && isReadable(selected.status) ? selected.agentId : undefined,
  )
  const approvals = $derived(readable ? reads.approvals(readable) : undefined)
  let approvalsCheckedAt = $state(Date.now())
  const pendingApprovals = $derived(
    approvals?.current?.calls.filter((call) => call.expiresAt > approvalsCheckedAt) ?? [],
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
  const reports = $derived(
    selected?.kind === 'dedicated' && isReadable(selected.status) ? reads.reports : undefined,
  )
  const reportHistory = $derived(memoryTranscript(reports?.current, Boolean(reports?.error)))
  const ackInFlight = new SvelteSet<string>()
  watch(
    () => {
      const agentId = readable
      if (!agentId) return undefined
      return (unread.current?.[agentId] ?? 0) > 0 ? agentId : undefined
    },
    (agentId) => {
      if (!agentId || ackInFlight.has(agentId)) return
      ackInFlight.add(agentId)
      void readNotifications(agentId)
        .catch(() => {})
        .finally(() => ackInFlight.delete(agentId))
    },
  )

  const handoffRevisions = new SvelteMap<string, HandoffRevisions>()
  const streamKey = $derived(streamKeyOf(summaries))
  const stream = createAgentEventStream(
    () => streamKey,
    (agentId, event) => {
      live.dispatch(agentId, event)
      handoffRevisions.set(agentId, nextHandoffRevisions(handoffRevisions.get(agentId), event))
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

  let workspace = $state<ReturnType<typeof AgentChat>>()

  async function loadEarlier(): Promise<void> {
    const agentId = currentAgentId
    const before = agentId === undefined ? undefined : live.live(agentId).earlier
    if (agentId === undefined || before === undefined) return
    const page = await earlierHistory({ agentId, before })
    const prepend = () => live.prepend(agentId, before, page)
    if (workspace && agentId === currentAgentId) workspace.insertAbove(prepend)
    else prepend()
  }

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
  const running = $derived(currentAgentId ? live.live(currentAgentId).running : false)
  const handoffRequestKey = $derived(
    received.items
      .flatMap((item) => (item.kind === 'user' && item.requestId ? [item.requestId] : []))
      .join('\u0000'),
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
          handoffRevisions.get(currentAgentId),
          handoffsForRequests,
        )
      : [],
  )
  const groupHandoffs = createHandoffGroups()
  const handoffGroups = $derived(
    groupHandoffs(currentAgentId ?? '', handoffBatches, handoffQueries),
  )
  const stopped = $derived(stoppedInput(conversation))
  const retryAvailable = $derived(
    !stopped?.handoffRewrite || canRetryRewrite(stopped.requestId, handoffBatches, handoffQueries),
  )
  const refusal = $derived(sendRefusal(selected))

  type Edit = { provider: string; modelId: string; tools: AgentTool[] }
  const editors = new SvelteMap<string, ReturnType<typeof createSettingsEditor<Edit>>>()
  const editing = $derived(currentAgentId ? editors.get(currentAgentId) : undefined)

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

  const applies = createApplyGate(async (agentId) => {
    const versions = agentVersions(agentId)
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
            const stored = await saveSettings({ agentId, requestId, expectedVersion, ...edit })
            if (stored === 'conflict') return stored
            if (stored === 'invalid-assignment') {
              toast('MCP ツールの割り当てが無効です', {
                description: '無効な選択を解除するか、ツールを再度割り当ててください。',
                variant: 'destructive',
              })
              return 'rejected'
            }
            if (stored === 'rejected') {
              toast('設定を保存できませんでした', { variant: 'destructive' })
              return stored
            }
            const applyFailed =
              stored.apply.state === 'failed' && stored.apply.appliedVersion < stored.version
            applies.saved(agentId, stored.version, applyFailed)
            onsettingssaved()
            if (applyFailed) toast('設定を反映できませんでした', { variant: 'destructive' })
            void detailReads.refresh(agentId)
            return { version: stored.version, result: applyFailed ? 'unapplied' : 'saved' }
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
            navigation.to?.route.id === '/(app)' || navigation.to?.route.id?.startsWith('/(app)/')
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
    if (from?.route.id === '/(app)/reviews' && !reviewing && phone.current) {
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

  let creatingFirst = $state(false)

  async function createFirst(): Promise<void> {
    creatingFirst = true
    try {
      await createFirstAgent()
    } catch (error) {
      toast('エージェントを作成できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
      void seedReads.refresh()
    } finally {
      creatingFirst = false
    }
  }

  const reloads = createSettingsReload(
    async (agentId) => {
      const query = reads.details(agentId)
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
      page.route.id === '/(app)/agents/[id]' && page.params.id
        ? resolve(`/(app)/agents/[id]${hash}`, { id: page.params.id })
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
    void goto(resolve('/(app)/agents/[id]', { id: encodeAgentId(agentId) }), { reset: false })
  }

  function chooseWorkspace(workspaceId: string | undefined): void {
    editing?.flush()
    if (!workspaceId) return
    workspacePane = 'conversation'
    void goto(resolve('/(app)/workspaces/[workspaceId]', { workspaceId }), { reset: false })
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
      if (!editors.has(agentId)) {
        await Promise.all([
          reads.details(agentId).catch(() => undefined),
          tools.catch(() => undefined),
        ])
        await tick()
      }
      const editor = editors.get(agentId)
      if (!editor) return 'unsaved'
      const shown = editor.base.version
      const settled = await editor.settle()
      if (settled !== 'saved') return settled
      return applies.applied(agentId, shown)
    },
    onStale: (agentId) => {
      reloads.reload(agentId)
      void catalogReads.refresh()
    },
  })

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
      toast('承認・拒否を反映できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    }
  }

  const profile = $derived({
    agent: current
      ? {
          displayName: current.displayName,
          ...(current.slug === undefined ? {} : { slug: current.slug }),
          status: current.status,
          avatar: current.avatar,
        }
      : {
          displayName: '',
          status: 'live' as const,
          avatar: { ...DEDICATED_IDENTITY, pose: 'idle' as const },
        },
    tasks: operations?.current?.tasks ?? [],
    operationsState: !readable
      ? ('unsupported' as const)
      : operations?.error
        ? ('error' as const)
        : operations?.current
          ? ('ready' as const)
          : ('loading' as const),
    retryOperations: () => {
      if (operations) void readAgain(operations)
    },
    moreMemories: operations?.current?.moreMemories ?? false,
    providers:
      tools.current && editing ? providerOptions(tools.current, editing.base.edit.provider) : [],
    models:
      tools.current && editing
        ? modelOptions(tools.current, editing.draft.provider, editing.base.edit)
        : [],
    activity: (operations?.current?.notifications ?? []).map((notification) =>
      activityOf(notification, { agents: summaries, mcpTools: tools.current?.mcpTools }),
    ),
    memories: operations?.current?.memories ?? [],
    disabled: !editing || reloads.locked(currentAgentId),
    modelUnavailable: Boolean(tools.current && editing && !isSavable(tools.current, editing.draft)),
    saveConflict: editing?.conflict ?? false,
    retrySave: editing?.retryNeeded ? () => editing?.retry() : undefined,
    onresolveconflict: (keep: boolean) => editing?.resolve(keep),
    onrename: currentAgentId
      ? (displayName: string) => reportRename(currentAgentId, { displayName }, agentChanged)
      : undefined,
  })
</script>

{#snippet workspaceSidebar()}
  <Sidebar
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
    now={new Date()}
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
    queue={composerState.queue}
    {mobile}
    focusToken={currentAgentId ?? ''}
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

<svelte:window onpagehide={composerState.caughtUp} />

{#if reviewing}
  <ReviewsPage
    bind:list={reviewList}
    bind:saveState={reviewSave}
    onchat={openChat}
    catalog={tools.current}
    catalogError={Boolean(tools.error)}
    onretrycatalog={() => void catalogReads.refresh()}
  />
{:else if registry.error && !registry.current}
  <AgentChatEmptyStates
    mode="connection-error"
    onretryregistry={() => void refreshRegistry()}
    onretryseed={() => void seedReads.refresh()}
    oncreatefirst={() => void createFirst()}
    onopencredentials={() => void openSettings({ section: 'credentials' })}
  />
{:else if
  registry.current && !mainAgentId && routeAgentId === undefined && routeWorkspaceId === undefined
}
  <AgentChatEmptyStates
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
{:else if !registry.current}
  <AgentChatEmptyStates
    mode="loading"
    onretryregistry={() => void refreshRegistry()}
    onretryseed={() => void seedReads.refresh()}
    oncreatefirst={() => void createFirst()}
    onopencredentials={() => void openSettings({ section: 'credentials' })}
  />
{:else if agentNotFound}
  <AgentChatEmptyStates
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
  <div class="flex h-dvh w-full overflow-hidden bg-background">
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
        <div class="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <p class="text-sm text-muted-foreground">ワークスペースが見つかりません。</p>
          <Button variant="secondary" onclick={() => choose(mainAgentId)}>
            メインエージェントへ
          </Button>
        </div>
      {:else}
        {#key routeWorkspaceId}
          <WorkspacePage
            {refreshAgents}
            workspaceId={routeWorkspaceId}
            {room}
            agents={summaries}
            {mainAgentId}
            onback={() => (workspacePane = 'list')}
            onupdated={() => void refreshRegistry()}
          />
        {/key}
      {/if}
    {/if}
  </div>
{:else}
  <AgentChat
    bind:this={workspace}
    bind:pane={workspacePane}
    agents={agentsNow}
    {mainAgentId}
    account={{ name: registry.current?.operator.email ?? '' }}
    bind:currentAgentId={() => currentAgentId, choose}
    linkAgents
    {profile}
    bind:provider={() => editing?.draft.provider ?? '', chooseProvider}
    bind:model={
      () => editing?.draft.modelId ?? '',
      (modelId) => {
        if (editing) change({ ...editing.draft, modelId })
      }
    }
    bind:tools={
      () => refreshMcpLabels(editing?.draft.tools ?? [], details?.current?.mcpServers),
      (next) => {
        if (editing) change({ ...editing.draft, tools: next })
      }
    }
    {composer}
    onreviews={openReviews}
    peek={running && composerState.draft.trim() !== ''}
    flights={live.flights}
    onland={live.land}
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
        live={reports ? reportHistory : conversation}
        settled={received.loaded}
        prose={opening?.prose}
        loadArtifact={downloadArtifact}
        agents={agentsNow}
        agentId={currentAgentId}
        {handoffs}
        optimistic={composerState.transcriptOptimistic}
        approvals={pendingApprovals}
        decisions={approvals?.current?.decisions}
        mcpTools={tools.current?.mcpTools}
        readOnly={selected?.status !== 'active'}
        onresolve={decide}
        onretry={retryAvailable ? (message) => void composerState.resend(message) : undefined}
        onearlier={loadEarlier}
      />
      {#if reports?.error}
        <p role="alert">整理結果を読み込めませんでした。</p>
      {:else if reports?.current?.length === 0}
        <p class="text-sm text-muted-foreground">記憶を整理すると、ここに結果が表示されます。</p>
      {/if}
      {#if approvals?.current?.nextCursor}
        <p class="mt-3 text-sm text-muted-foreground">
          ほかにも承認待ちの操作があります。表示中の操作に応答すると続きが表示されます。
        </p>
      {/if}
      <AgentChatStatusCallouts
        disconnected={Boolean(stream.disconnected && readable && !stream.hasSnapshot(readable))}
        settingsError={Boolean(details?.error || tools.error)}
        approvalsError={approvals?.error}
        onreloadsettings={() => {
          if (currentAgentId && details?.error) void detailReads.refresh(currentAgentId)
          if (tools.error) void catalogReads.refresh()
        }}
        onreloadapprovals={() => {
          if (approvals) void readAgain(approvals)
        }}
      />
    {/if}
  </AgentChat>
{/if}
<WorkspaceCreateDialog
  bind:open={createWorkspaceOpen}
  agents={summaries}
  {mainAgentId}
  oncreated={workspaceCreated}
/>
<Toaster />
