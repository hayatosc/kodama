<script lang="ts">
  import { afterNavigate, beforeNavigate, goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import { tick } from 'svelte'
  import { SvelteMap, SvelteSet } from 'svelte/reactivity'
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
  import { toast, Toaster } from '#shared/ui/toast/index.js'
  import {
    agentApprovals,
    agentDetails,
    agentHistory,
    agentMemories,
    agentOperations,
    agentState,
    memoryReports,
    catalog,
    createFirstAgent,
    forgetMemory,
    manageReservation,
    missingSeedProviders,
    downloadArtifact,
    readNotifications,
    reviseMemory,
    resolveApproval,
    saveSettings,
    workspace,
  } from '../api/workspace.remote.js'
  import { workActivity } from '../model/activity.js'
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
  import {
    emptyLive,
    memoryTranscript,
    replayed,
    withEarlier,
    type AgentLive,
  } from '../model/transcript.js'
  import Transcript from './Transcript.svelte'
  import Workspace from './Workspace.svelte'
  import WorkspaceEmptyStates from './WorkspaceEmptyStates.svelte'
  import WorkspaceStatusCallouts from './WorkspaceStatusCallouts.svelte'
  import type { AgentTool, MemoryRevision, ReservationMove } from '#widgets/profile-panel/index.js'
  import type {
    AgentSummary,
    MemoryView,
    ResolveDeferredCallRequest,
  } from '@kodama/agents/protocol'

  let { onsettingssaved, routeAgentId }: { onsettingssaved: () => void; routeAgentId?: string } =
    $props()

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

  const registry = workspace()
  const registryReads = createQueryRefresh<void>(() => registry)
  const firstAgent = missingSeedProviders()
  const seedReads = createQueryRefresh<void>(() => firstAgent)
  const tools = catalog()
  const catalogReads = createQueryRefresh<void>(() => tools)
  const detailReads = createQueryRefresh(agentDetails)

  const summaries = $derived(registry.current?.agents ?? [])
  const mainAgentId = $derived(mainAgentOf(summaries, registry.current?.mainAgentId))
  const rows = $derived(
    sidebarRows(summaries, registry.current?.unread ?? {}, mainAgentId, registry.current?.waiting),
  )
  const routeAgentFound = $derived(
    routeAgentId !== undefined && rows.some((row) => row.agentId === routeAgentId),
  )
  const agentNotFound = $derived(
    Boolean(registry.current && mainAgentId && routeAgentId !== undefined && !routeAgentFound),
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
      toast('記憶を削除しました', { variant: 'success', duration: 4000 })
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
    selected?.kind === 'dedicated' && isReadable(selected.status) ? memoryReports() : undefined,
  )
  const reportHistory = $derived(memoryTranscript(reports?.current, Boolean(reports?.error)))
  let reading = $state<string>()
  const ackInFlight = new SvelteSet<string>()
  watch(
    () => {
      const agentId = readable
      if (!agentId || agentId !== reading || parseSettingsHash(page.url.hash)) return undefined
      const unread =
        (registry.current?.unread[agentId] ?? 0) > 0 ||
        operations?.current?.notifications.some((notice) => notice.readAt === null)
      return unread ? agentId : undefined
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
  )
  const live = createLiveWorkspace(
    () => rows,
    Date.now,
    (agentId) => {
      void registryReads.refresh()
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
      return applies.applied(
        agentId,
        shown,
        summaries.find((agent) => agent.agentId === agentId),
      )
    },
    onStale: (agentId) => {
      reloads.reload(agentId)
      void catalogReads.refresh()
    },
    onFailed: () => void registryReads.refresh(),
  })

  let starterPicks = $state(0)

  function startWith(text: string): void {
    composerState.setDraft(text)
    starterPicks += 1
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
      void registryReads.refresh()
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
      if (status === 'updated' || status === 'cancelled')
        toast(words.done, { variant: 'success', duration: 4000 })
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
    providers:
      tools.current && editing ? providerOptions(tools.current, editing.base.edit.provider) : [],
    models:
      tools.current && editing
        ? modelOptions(tools.current, editing.draft.provider, editing.base.edit)
        : [],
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

{#snippet composer(mobile: boolean)}
  <Composer
    bind:value={() => composerState.draft, composerState.setDraft}
    bind:attachments={() => composerState.attachments, composerState.setAttachments}
    agentName={current?.displayName ?? ''}
    running={running || composerState.uploading}
    starting={composerState.starting}
    queue={composerState.queue}
    {mobile}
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
    onsend={(text, files) => void composerState.send(text, 'steer', files)}
    onqueue={(text, files) => void composerState.send(text, 'followUp', files)}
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
    onretryregistry={() => void registryReads.refresh()}
    onretryseed={() => void seedReads.refresh()}
    oncreatefirst={() => void createFirst()}
    onopencredentials={() => void openSettings({ section: 'credentials' })}
  />
{:else if registry.current && !mainAgentId}
  <WorkspaceEmptyStates
    mode="onboarding"
    missingProviders={firstAgent.current}
    seedError={Boolean(firstAgent.error)}
    {creatingFirst}
    onretryregistry={() => void registryReads.refresh()}
    onretryseed={() => void seedReads.refresh()}
    oncreatefirst={() => void createFirst()}
    onopencredentials={() => void openSettings({ section: 'credentials' })}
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
    onopenmain={() => choose(mainAgentId)}
  />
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
    onseekhistory={() => transcript?.renderAll()}
    onreading={(id) => (reading = id)}
    onsettings={(agentId) => void openSettings(agentId ? { section: 'agents', agentId } : {})}
    agentSummaries={summaries}
    onagentchanged={agentChanged}
  >
    {#if currentAgentId}
      <Transcript
        bind:this={transcript}
        live={reports ? reportHistory : live.live(currentAgentId)}
        earlier={reports ? undefined : earlier}
        loadArtifact={downloadArtifact}
        agents={rows}
        agentId={currentAgentId}
        optimistic={composerState.transcriptOptimistic}
        approvals={pendingApprovals}
        decisions={approvals?.current?.decisions}
        mcpTools={tools.current?.mcpTools}
        readOnly={selected?.status !== 'active'}
        onresolve={decide}
        onopenagent={choose}
        starters={!readable ? [] : readable === mainAgentId ? STARTERS : STARTERS.slice(0, 1)}
        onstart={startWith}
        onretry={(text, files) => void composerState.send(text, 'steer', files)}
      />
      {#if reports?.current && !reports.error && reportHistory.items.length === 0}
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
<Toaster />
