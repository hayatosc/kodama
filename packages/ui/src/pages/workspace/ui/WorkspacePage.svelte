<script lang="ts">
  import { afterNavigate, beforeNavigate, goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import { tick } from 'svelte'
  import { MediaQuery, SvelteMap, SvelteSet } from 'svelte/reactivity'
  import { activityOf } from '#entities/activity/index.js'
  import { DEDICATED_IDENTITY, isListed, isReadable, mainAgentOf } from '#entities/agent/index.js'
  import { Composer } from '#features/compose-message/index.js'
  import { reportRename } from '#features/manage-agent/index.js'
  import { refreshAgentReads } from '#features/manage-agent/model/reads.js'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { createQueryRefresh } from '#shared/api/query-refresh.js'
  import { readAgain } from '#shared/api/read-again.js'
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
  import {
    agentApprovals,
    agentDetails,
    agentOperations,
    agentVersions,
    memoryReports,
    catalog,
    createFirstAgent,
    missingSeedProviders,
    downloadArtifact,
    handoffsForRequests,
    readNotifications,
    resolveApproval,
    saveSettings,
    waitingWorkspaces,
    workspace,
  } from '../api/workspace.remote.js'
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
  import { createLiveWorkspace } from '../model/live.svelte.js'
  import { createApplyGate } from '../model/outbox.js'
  import { createSettingsReload } from '../model/reload.svelte.js'
  import { createWorkspaceRoomState } from '../model/room-state.svelte.js'
  import { createSettingsEditor } from '../model/settings-editor.svelte.js'
  import { memoryTranscript, transcriptItems } from '../model/transcript.js'
  import {
    mergeWorkspaceLists,
    replaceWorkspaceOverrides,
    upsertWorkspaceOverride,
  } from '../model/workspace-list.js'
  import HandoffCards from './HandoffCards.svelte'
  import Transcript from './Transcript.svelte'
  import Workspace from './Workspace.svelte'
  import WorkspaceCreateDialog from './WorkspaceCreateDialog.svelte'
  import WorkspaceEmptyStates from './WorkspaceEmptyStates.svelte'
  import WorkspaceRoom from './WorkspaceRoom.svelte'
  import WorkspaceStatusCallouts from './WorkspaceStatusCallouts.svelte'
  import type { AgentTool } from '#widgets/profile-panel/index.js'
  import type {
    AgentSummary,
    ResolveDeferredCallRequest,
    WorkspaceSummary,
    WorkspaceView,
  } from '@kodama/agents/protocol'

  let {
    onsettingssaved,
    routeAgentId,
    routeWorkspaceId,
  }: { onsettingssaved: () => void; routeAgentId?: string; routeWorkspaceId?: string } = $props()

  const REGISTRY_REFRESH_MS = 30_000
  const SAVE_DELAY_MS = 600

  const registry = workspace()
  const registryReads = createQueryRefresh<void>(() => registry)

  async function refreshAgents(): Promise<AgentSummary[]> {
    await registry.refresh()
    if (registry.error) throw registry.error
    return registry.current?.agents ?? []
  }
  const firstAgent = missingSeedProviders()
  const seedReads = createQueryRefresh<void>(() => firstAgent)
  const tools = catalog()
  const catalogReads = createQueryRefresh<void>(() => tools)
  const detailReads = createQueryRefresh(agentDetails)

  const phone = new MediaQuery('(width < 64rem)', false)
  let workspacePane = $state<'list' | 'conversation'>('conversation')
  let workspaceOverrides = $state<Record<string, WorkspaceSummary>>({})
  let pinnedWorkspaces = $state<Record<string, boolean>>({})
  let createWorkspaceOpen = $state(false)
  let waitingOpen = $state(false)
  const waitingList = waitingWorkspaces()
  const waitingWorking = $derived(
    waitingList.current?.workspaces.filter((item) => item.working).length ?? 0,
  )
  const waitingUnread = $derived(
    waitingList.current?.workspaces.reduce((total, item) => {
      const summary = liveWorkspaces.find((workspace) => workspace.workspaceId === item.workspaceId)
      return total + (summary?.unreadCount ?? 0)
    }, 0) ?? 0,
  )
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

  const summaries = $derived(registry.current?.agents ?? [])
  const mainAgentId = $derived(mainAgentOf(summaries))
  const rows = $derived(sidebarRows(summaries, registry.current?.unread ?? {}, mainAgentId))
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
  const approvals = $derived(readable ? agentApprovals({ agentId: readable }) : undefined)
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
  const operations = $derived(readable ? agentOperations(readable) : undefined)
  const reports = $derived(
    selected?.kind === 'dedicated' && isReadable(selected.status) ? memoryReports() : undefined,
  )
  const reportHistory = $derived(memoryTranscript(reports?.current, Boolean(reports?.error)))
  const ackInFlight = new SvelteSet<string>()
  watch(
    () => {
      const agentId = readable
      if (!agentId) return undefined
      return (registry.current?.unread[agentId] ?? 0) > 0 ? agentId : undefined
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
    (agentId, event) => live.dispatch(agentId, event),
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

  const details = $derived(currentAgentId ? agentDetails(currentAgentId) : undefined)
  const agentsNow = $derived(live.agents)
  const current = $derived(agentsNow.find((agent) => agent.agentId === currentAgentId))
  const running = $derived(currentAgentId ? live.live(currentAgentId).running : false)
  const currentTranscript = $derived(
    reports ? reportHistory : currentAgentId ? live.live(currentAgentId) : undefined,
  )
  const handoffRequestIds = $derived(
    currentTranscript
      ? [
          ...new Set(
            transcriptItems(currentTranscript)
              .filter(
                (item): item is Extract<typeof item, { kind: 'user' }> & { requestId: string } =>
                  item.kind === 'user' && item.requestId !== undefined,
              )
              .map((item) => item.requestId),
          ),
        ]
      : [],
  )
  const handoffRevision = $derived(
    currentTranscript
      ? transcriptItems(currentTranscript).length * 1000 +
          (currentTranscript.running ? 1 : 0) +
          (currentTranscript.draft?.length ?? 0)
      : 0,
  )
  const handoffQuery = $derived(
    currentAgentId && handoffRequestIds.length > 0
      ? handoffsForRequests({
          agentId: currentAgentId,
          requestIds: handoffRequestIds,
          revision: handoffRevision,
        })
      : undefined,
  )
  const handoffGroups = $derived.by(() => {
    const groups = new SvelteMap<string, import('@kodama/agents/protocol').HandoffView[]>()
    for (const handoff of handoffQuery?.current ?? []) {
      const group = groups.get(handoff.sourceRequestId) ?? []
      group.push(handoff)
      groups.set(handoff.sourceRequestId, group)
    }
    return groups
  })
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
      void registryReads.refresh()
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
      catalogNow: tools.current,
      agentId: currentAgentId,
      working: selected?.kind === 'working',
    }),
    ({ loaded, catalogNow, agentId, working }) => {
      if (!loaded || !catalogNow || !agentId) return
      const versionOf = ({ config, mcpServers }: typeof loaded) => ({
        version: config.version,
        edit: {
          provider: config.settings.model.provider,
          modelId: config.settings.model.modelId,
          tools: working ? toolRows(catalogNow, config.settings, mcpServers) : [],
        },
      })
      const initial = versionOf(loaded)
      const existing = editors.get(agentId)
      if (existing) {
        existing.loaded(initial)
        return
      }
      editors.set(
        agentId,
        createSettingsEditor<Edit>(
          initial,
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
            return versionOf(await query)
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
    void registryReads.refresh()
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
    void registryReads.refresh()
  }

  export function configChanged(agentId: string): void {
    reloads.reload(agentId)
  }

  async function agentChanged(agentId: string): Promise<void> {
    await Promise.all([registryReads.refresh(), refreshAgentReads(agentId)])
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
      if (!editors.has(agentId)) {
        await Promise.all([agentDetails(agentId), tools])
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
      void registryReads.refresh()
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
    onsend={(text, files) => void composerState.send(text, 'steer', files)}
    onqueue={(text, files) => void composerState.send(text, 'followUp', files)}
    oncancel={() => void composerState.cancel()}
  />
{/snippet}

<svelte:window onpagehide={composerState.caughtUp} />

{#if registry.error && !registry.current}
  <WorkspaceEmptyStates
    mode="connection-error"
    onretryregistry={() => void registryReads.refresh()}
    onretryseed={() => void seedReads.refresh()}
    oncreatefirst={() => void createFirst()}
    onopencredentials={() => void openSettings({ section: 'credentials' })}
  />
{:else if
  registry.current && !mainAgentId && routeAgentId === undefined && routeWorkspaceId === undefined
}
  <WorkspaceEmptyStates
    mode={summaries.length > 0 ? 'choose-main' : 'onboarding'}
    missingProviders={firstAgent.current}
    seedError={Boolean(firstAgent.error)}
    {creatingFirst}
    onretryregistry={() => void registryReads.refresh()}
    onretryseed={() => void seedReads.refresh()}
    oncreatefirst={() => void createFirst()}
    onopencredentials={() => void openSettings({ section: 'credentials' })}
    onopenmain={() => void openSettings({ section: 'agents' })}
  />
{:else if !registry.current}
  <WorkspaceEmptyStates
    mode="loading"
    onretryregistry={() => void registryReads.refresh()}
    onretryseed={() => void seedReads.refresh()}
    oncreatefirst={() => void createFirst()}
    onopencredentials={() => void openSettings({ section: 'credentials' })}
  />
{:else if agentNotFound}
  <WorkspaceEmptyStates
    mode="agent-not-found"
    onretryregistry={() => void registryReads.refresh()}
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
      <div class={phone.current ? 'w-full' : 'flex shrink-0'}>
        {@render workspaceSidebar()}
      </div>
    {/if}
    {#if !phone.current || workspacePane === 'conversation'}
      {#if workspaceNotFound}
        <div class="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <p class="text-sm text-muted-foreground">Workspace が見つかりません。</p>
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
            onupdated={() => void registryReads.refresh()}
          />
        {/key}
      {/if}
    {/if}
  </div>
{:else}
  <Workspace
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
              if (waitingOpen) void waitingList.refresh()
            }}
          >
            待ち一覧{waitingList.current
              ? `（返信中 ${waitingWorking}・未読 ${waitingUnread}）`
              : ''}
          </Button>
        </div>
        {#if waitingOpen}
          <section class="mb-3 rounded-2xl border bg-card p-3 text-sm" aria-label="待ち一覧">
            {#if waitingList.error}
              <div class="flex items-center justify-between gap-2">
                <p class="text-muted-foreground">待ち一覧を取得できませんでした。</p>
                <Button size="sm" variant="secondary" onclick={() => void waitingList.refresh()}>
                  再読み込み
                </Button>
              </div>
            {:else if !waitingList.current}
              <p class="text-muted-foreground">待ち一覧を読み込み中…</p>
            {:else if waitingList.current.workspaces.length}
              <ul class="flex flex-col gap-2">
                {#each waitingList.current.workspaces as item (item.workspaceId)}
                  <li class="flex items-start justify-between gap-2">
                    <span>
                      <span class="font-semibold">{item.name}</span>
                      {#if item.goals}
                        <span class="block text-xs text-muted-foreground">{item.goals}</span>
                      {/if}
                      <span class="mt-1 flex flex-wrap gap-1.5 text-xs text-muted-foreground">
                        {#if item.working}<span>返信中</span>{/if}
                        {const unread = $derived(
                          liveWorkspaces.find(
                            (workspace) => workspace.workspaceId === item.workspaceId,
                          )?.unreadCount ?? 0,
                        )}
                        {#if unread > 0}<span>未読 {unread}</span>{/if}
                      </span>
                    </span>
                    <button
                      type="button"
                      class="shrink-0 text-primary underline"
                      onclick={() => chooseWorkspace(item.workspaceId)}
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
      <Transcript
        live={reports ? reportHistory : live.live(currentAgentId)}
        loadArtifact={downloadArtifact}
        agents={agentsNow}
        agentSummaries={summaries}
        agentId={currentAgentId}
        workspaces={liveWorkspaces}
        {handoffGroups}
        HandoffComponent={HandoffCards}
        onhandoffchanged={() => handoffQuery?.refresh()}
        optimistic={composerState.transcriptOptimistic}
        approvals={pendingApprovals}
        decisions={approvals?.current?.decisions}
        mcpTools={tools.current?.mcpTools}
        readOnly={selected?.status !== 'active'}
        onresolve={decide}
        onretry={(text, files) => void composerState.send(text, 'steer', files)}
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
      <WorkspaceStatusCallouts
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
  </Workspace>
{/if}
<WorkspaceCreateDialog
  bind:open={createWorkspaceOpen}
  agents={summaries}
  {mainAgentId}
  oncreated={workspaceCreated}
/>
<Toaster />
