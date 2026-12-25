<script lang="ts">
  import { afterNavigate, beforeNavigate, goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import { tick, untrack } from 'svelte'
  import { SvelteMap, SvelteSet } from 'svelte/reactivity'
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
  import { toast, Toaster } from '#shared/ui/toast/index.js'
  import { createWorkspaceReads, type InitialReads } from '../api/initial-reads.js'
  import {
    agentDetails,
    agentVersions,
    createFirstAgent,
    downloadArtifact,
    earlierHistory,
    readNotifications,
    resolveApproval,
    saveSettings,
  } from '../api/workspace.remote.js'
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
  import { createSettingsEditor } from '../model/settings-editor.svelte.js'
  import { emptyLive, memoryTranscript } from '../model/transcript.js'
  import Transcript from './Transcript.svelte'
  import Workspace from './Workspace.svelte'
  import WorkspaceEmptyStates from './WorkspaceEmptyStates.svelte'
  import WorkspaceStatusCallouts from './WorkspaceStatusCallouts.svelte'
  import type { AgentTool } from '#widgets/profile-panel/index.js'
  import type {
    AgentCatalog,
    AgentSummary,
    ResolveDeferredCallRequest,
  } from '@kodama/agents/protocol'

  let {
    onsettingssaved,
    routeAgentId,
    initial,
  }: {
    onsettingssaved: () => void
    routeAgentId?: string
    initial: InitialReads
  } = $props()

  const REGISTRY_REFRESH_MS = 30_000
  const SAVE_DELAY_MS = 600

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

  const known = $derived(registry.current)
  const summaries = $derived(known?.agents ?? [])
  const mainAgentId = $derived(mainAgentOf(summaries))
  const rows = $derived(sidebarRows(summaries, unread.current ?? {}, mainAgentId))
  const routeAgentFound = $derived(
    routeAgentId !== undefined && rows.some((row) => row.agentId === routeAgentId),
  )
  const agentNotFound = $derived(
    Boolean(known && mainAgentId && routeAgentId !== undefined && !routeAgentFound),
  )
  const currentAgentId = $derived(
    routeAgentId !== undefined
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
  const reports = $derived(
    selected?.kind === 'dedicated' && isReadable(selected.status) ? reads.reports : undefined,
  )
  const reportHistory = $derived(memoryTranscript(reports?.current, Boolean(reports?.error)))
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

  const streamKey = $derived(streamKeyOf(summaries))
  const stream = createAgentEventStream(
    () => streamKey,
    (agentId, event) => live.dispatch(agentId, event),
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

  let workspace = $state<ReturnType<typeof Workspace>>()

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
    moreMemories: operationsNow?.moreMemories ?? false,
    providers: tools.current && saved ? providerOptions(tools.current, saved.provider) : [],
    models: tools.current && draft ? modelOptions(tools.current, draft.provider, saved) : [],
    activity: (operationsNow?.notifications ?? []).map((notification) =>
      activityOf(notification, { agents: summaries, mcpTools: tools.current?.mcpTools }),
    ),
    memories: operationsNow?.memories ?? [],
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
    onretryregistry={() => void refreshRegistry()}
    onretryseed={() => void seedReads.refresh()}
    oncreatefirst={() => void createFirst()}
    onopencredentials={() => void openSettings({ section: 'credentials' })}
  />
{:else if known && !mainAgentId}
  <WorkspaceEmptyStates
    mode="onboarding"
    missingProviders={firstAgent.current}
    seedError={Boolean(firstAgent.error)}
    {creatingFirst}
    onretryregistry={() => void refreshRegistry()}
    onretryseed={() => void seedReads.refresh()}
    oncreatefirst={() => void createFirst()}
    onopencredentials={() => void openSettings({ section: 'credentials' })}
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
    onopenmain={() => choose(mainAgentId)}
  />
{:else}
  <Workspace
    bind:this={workspace}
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
    onsettings={(agentId) => void openSettings(agentId ? { section: 'agents', agentId } : {})}
    agentSummaries={summaries}
    onagentchanged={agentChanged}
  >
    {#if currentAgentId}
      <Transcript
        live={conversation}
        settled={received.loaded}
        prose={opening?.prose}
        loadArtifact={downloadArtifact}
        agents={agentsNow}
        agentId={currentAgentId}
        optimistic={composerState.transcriptOptimistic}
        approvals={pendingApprovals}
        decisions={approvalPage?.decisions}
        mcpTools={tools.current?.mcpTools}
        readOnly={selected?.status !== 'active'}
        onresolve={decide}
        onretry={(text, files) => void composerState.send(text, 'steer', files)}
        onearlier={loadEarlier}
      />
      {#if reports?.error}
        <p role="alert">整理結果を読み込めませんでした。</p>
      {:else if reports?.current?.length === 0}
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
<Toaster />
