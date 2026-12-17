<script lang="ts">
  import { afterNavigate, beforeNavigate, goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { Bird, Unplug } from '@lucide/svelte'
  import { untrack } from 'svelte'
  import { on } from 'svelte/events'
  import { SvelteMap, SvelteSet } from 'svelte/reactivity'
  import { activityOf } from '#entities/activity/index.js'
  import { isReadable } from '#entities/agent/index.js'
  import { Composer } from '#features/compose-message/index.js'
  import { announce } from '#shared/lib/announce.js'
  import { useInterval, useMount, useTimeout, watch } from '#shared/lib/effects/index.js'
  import { reasonOf } from '#shared/lib/failure.js'
  import { createQueryRefresh } from '#shared/lib/query-refresh.js'
  import { readAgain } from '#shared/lib/read-again.js'
  import {
    parseSettingsHash,
    settingsHash,
    type SettingsRoute,
  } from '#shared/lib/settings-route.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Empty from '#shared/ui/empty/index.js'
  import { Skeleton } from '#shared/ui/skeleton/index.js'
  import { toast, Toaster } from '#shared/ui/toast/index.js'
  import {
    agentDetails,
    agentApprovals,
    agentOperations,
    agentVersions,
    missingSeedProviders,
    readNotifications,
    cancelRun,
    catalog,
    createFirstAgent,
    resolveApproval,
    saveSettings,
    sendInput,
    workspace,
  } from '../api/workspace.remote.js'
  import {
    isListed,
    isSavable,
    mainAgentOf,
    modelFor,
    modelOptions,
    parseAgentFrame,
    providerOptions,
    reconnectDelay,
    rebaseEdit,
    sameEdit,
    selectedAgentOf,
    sendRefusal,
    sidebarRows,
    streamKeyOf,
    streamOpenDuration,
    toolRows,
  } from '../model/connect.js'
  import { createLiveWorkspace } from '../model/live.svelte.js'
  import { createApplyGate, createOutbox, type Outgoing } from '../model/outbox.js'
  import { createOutgoing, shownQueue } from '../model/outgoing.svelte.js'
  import { createSettingsReload } from '../model/reload.svelte.js'
  import { createSettingsEditor } from '../model/settings-editor.svelte.js'
  import {
    landedRequestIds,
    pendingEchoes,
    pendingFollowUps,
    userItemKeys,
    type OptimisticSend,
  } from '../model/transcript.js'
  import Transcript from './Transcript.svelte'
  import Workspace from './Workspace.svelte'
  import type { AgentTool } from '#widgets/profile-panel/index.js'
  import type { AgentSummary, ResolveDeferredCallRequest } from '@kodama/agents/protocol'

  let { onsettingssaved }: { onsettingssaved: () => void } = $props()

  /** How often the registry, visible approvals, and operations are read again. */
  const REGISTRY_REFRESH_MS = 30_000
  /** How long the details wait after the last edit before saving it as a version. */
  const SAVE_DELAY_MS = 600

  const registry = workspace()
  const registryReads = createQueryRefresh<void>(() => registry)
  const firstAgent = missingSeedProviders()
  const seedReads = createQueryRefresh<void>(() => firstAgent)
  const tools = catalog()
  const catalogReads = createQueryRefresh<void>(() => tools)
  const detailReads = createQueryRefresh(agentDetails)

  const summaries = $derived(registry.current?.agents ?? [])
  const mainAgentId = $derived(mainAgentOf(summaries))
  const rows = $derived(sidebarRows(summaries, registry.current?.unread ?? {}, mainAgentId))
  let chosenAgentId: string | undefined = $state()
  const currentAgentId = $derived(selectedAgentOf(rows, chosenAgentId, mainAgentId))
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
  // Opening an agent acknowledges its notifications: while the registry counts unread rows for
  // it, mark them read (exact-seq acks server-side) so the sidebar badge and bold activity rows
  // clear on the following recount. The unread count, not the activity page, decides whether an
  // ack is needed; in-flight calls are untracked so a failed ack retries on a later refresh
  // instead of looping immediately.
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
  let recoverStream: (() => void) | undefined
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
    () => recoverStream?.(),
  )
  useMount(() => () => live.dispose())
  const details = $derived(currentAgentId ? agentDetails(currentAgentId) : undefined)
  const agentsNow = $derived(live.agents)
  const current = $derived(agentsNow.find((agent) => agent.agentId === currentAgentId))
  const running = $derived(currentAgentId ? live.live(currentAgentId).running : false)
  const refusal = $derived(sendRefusal(selected))

  let drafts: Record<string, string> = $state({})
  const draft = $derived(currentAgentId ? (drafts[currentAgentId] ?? '') : '')
  function setDraft(text: string): void {
    if (currentAgentId) drafts[currentAgentId] = text
  }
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

  // Every working agent's events arrive on one stream; a new set of agents opens a new one.
  const streamKey = $derived(streamKeyOf(summaries))
  const snapshots = new SvelteSet<string>()
  let disconnected = $state(false)
  watch(
    () => streamKey,
    (key) => {
      snapshots.clear()
      disconnected = false
      if (!key) return
      let source: EventSource | undefined
      let retry: ReturnType<typeof setTimeout> | undefined
      let wait = 0
      const open = () => {
        const opened = new EventSource('/api/events')
        const openDuration = streamOpenDuration(opened)
        source = opened
        on(opened, 'agent', (message) => {
          if (!(message instanceof MessageEvent) || typeof message.data !== 'string') return
          const frame = parseAgentFrame(message.data)
          if (source !== opened || !frame) return
          if (frame.event.type === 'snapshot') snapshots.add(frame.agentId)
          live.dispatch(frame.agentId, frame.event)
        })
        // The browser would reconnect at a fixed pace; a stream that keeps failing backs off.
        on(opened, 'error', () => {
          opened.close()
          if (source !== opened) return
          source = undefined
          snapshots.clear()
          disconnected = true
          wait = reconnectDelay(wait, openDuration())
          retry = setTimeout(open, wait)
        })
      }
      recoverStream = () => {
        if (!source) return // A failed connection already has a backoff retry.
        source.close()
        snapshots.clear()
        disconnected = true
        open()
      }
      open()
      return () => {
        recoverStream = undefined
        clearTimeout(retry)
        source?.close()
        source = undefined
      }
    },
  )

  useInterval(
    () => {
      void registryReads.refresh()
      if (approvals) void readAgain(approvals)
      if (operations) void readAgain(operations)
    },
    () => REGISTRY_REFRESH_MS,
  )

  watch(
    () => ({
      loaded: details?.current,
      catalogNow: tools.current,
      agentId: currentAgentId,
      working: selected?.kind === 'working',
    }),
    ({ loaded, catalogNow, agentId, working }) => {
      if (!loaded || !catalogNow || !agentId) return
      const versionOf = ({ config }: typeof loaded) => ({
        version: config.version,
        edit: {
          provider: config.settings.model.provider,
          modelId: config.settings.model.modelId,
          tools: working ? toolRows(catalogNow, config.settings) : [],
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
              description: reasonOf(error),
              variant: 'destructive',
            }),
          SAVE_DELAY_MS,
        ),
      )
    },
  )

  const applies = createApplyGate(async (agentId) => {
    const versions = agentVersions(agentId)
    await versions.refresh()
    return await versions
  })

  function change(edit: Edit): void {
    if (editing && tools.current && isSavable(tools.current, edit)) editing.change(edit)
  }

  beforeNavigate((navigation) => {
    for (const editor of editors.values()) editor.flush()
    if (Array.from(editors.values()).some((editor) => editor.unsaved)) {
      if (navigation.type === 'leave') navigation.cancel()
      else if (
        (navigation.willUnload || navigation.to?.route.id !== navigation.from?.route.id) &&
        !window.confirm('未保存の設定があります。保存せずに移動しますか？')
      )
        navigation.cancel()
    }
  })

  // The settings dialog writes versions, names, and credentials this page does not watch, so
  // closing it reads them again; otherwise the next edit here starts from a stale version.
  afterNavigate(({ from, to }) => {
    if (!from || parseSettingsHash(from.url.hash) === undefined) return
    if (!to || parseSettingsHash(to.url.hash) !== undefined) return
    void registryReads.refresh()
    void catalogReads.refresh()
    if (currentAgentId) reloads.reload(currentAgentId)
    else void seedReads.refresh()
  })

  /** A credential change in Settings can change the models offered and the first agent's seed. */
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
        description: reasonOf(error),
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
        description: reasonOf(error),
        variant: 'destructive',
      }),
  )
  useMount(() => () => reloads.dispose())

  // Track the version, not the detail object: a reread at the same version must not loop.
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

  /** Settings can be open on an agent other than the one selected in the workspace. */
  export function observedAgents(): readonly AgentSummary[] {
    return summaries
  }

  /** A lifecycle command can settle after the close-time registry read has started. */
  export function registryChanged(): void {
    void registryReads.refresh()
  }

  /** A Settings write can finish after close, or after selection moved to a different agent. */
  export function configChanged(agentId: string): void {
    reloads.reload(agentId)
  }

  /**
   * Opens the settings dialog over the workspace once every save here has ended, so the dialog
   * reads the configuration they wrote; closing it goes back to this entry.
   */
  async function openSettings(route: SettingsRoute = {}): Promise<void> {
    await Promise.all(Array.from(editors.values(), (editor) => editor.settle()))
    await goto(resolve(`/${settingsHash(route)}`), {
      reset: false,
      state: { settingsOpened: true },
      persistState: true,
    })
  }

  function choose(agentId: string | undefined): void {
    editing?.flush()
    chosenAgentId = agentId
  }

  /** A provider is chosen together with one of its models, never with another provider's. */
  function chooseProvider(next: string): void {
    if (tools.current && editing)
      change({
        ...editing.draft,
        provider: next,
        modelId: modelFor(tools.current, next, editing.draft.modelId),
      })
  }

  // If the acknowledgement is lost, a retry gets the same receipt. Keep its original stream
  // boundary with the retryable draft; a reconnect may have skipped the terminal event.
  const unknownLabels = new SvelteMap<string, (submissionId: number) => void>()

  /**
   * In-flight sends. The bubbles are derived from this list and from the committed user-message
   * keys, so a streamed token does not rebuild them and a landed entry drops its echo.
   */
  const outgoing = createOutgoing()
  const userItems = $derived(currentAgentId ? live.live(currentAgentId).items : [])
  const serverQueue = $derived(currentAgentId ? live.queue(currentAgentId) : [])
  // Strings, not the live objects: a draft token keeps the same keys and the same queue text.
  const echoed = $derived(`${currentAgentId ?? ''}\n${userItemKeys(userItems).join('\n')}`)
  const queueSig = $derived(
    `${currentAgentId ?? ''}\n${serverQueue.map((item) => `${item.submissionId}:${item.text}`).join('\n')}`,
  )
  const optimistic = $derived.by(() => {
    const keys = echoed
    const stored = outgoing.all
    return pendingEchoes(
      untrack(() => {
        void keys
        return userItems
      }),
      // Every send of this agent, so the oldest matching text takes the new entry.
      stored.filter((send) => send.agentId === currentAgentId),
    )
  })
  const extraQueue = $derived.by(() => {
    const signature = queueSig
    const keys = echoed
    const stored = outgoing.all
    return pendingFollowUps(
      untrack(() => {
        void signature
        return serverQueue
      }),
      stored.filter((send) => send.agentId === currentAgentId),
      untrack(() => {
        void keys
        return userItems
      }),
    )
  })
  const composerQueue = $derived.by(() => {
    const signature = queueSig
    const extras = extraQueue
    return shownQueue(
      untrack(() => {
        void signature
        return serverQueue
      }),
      extras,
    )
  })

  // A message runs under the settings the pane shows, so it waits for their saves to be applied.
  const outbox = createOutbox(
    async (agentId) => {
      const editor = editors.get(agentId)
      if (!editor) return 'unsaved'
      const shown = editor.base.version
      const settled = await editor.settle()
      if (settled !== 'saved') return settled
      return applies.applied(agentId, shown)
    },
    async (message) => {
      const label =
        unknownLabels.get(message.requestId) ?? live.labelOnAck(message.agentId, message.content)
      try {
        const ack = await sendInput(message)
        if (ack !== 'stale') {
          label(ack.submissionId)
          unknownLabels.delete(message.requestId)
        }
        return ack
      } catch (error) {
        unknownLabels.set(message.requestId, label)
        throw error
      }
    },
  )

  let retrying: string[] = $state.raw<string[]>([])
  let storageReady = $state(false)
  const reconciled = new SvelteSet<string>()

  useMount(() => {
    outgoing.load()
    storageReady = true
  })

  // The first snapshot is the only moment a restored send can be judged. Later snapshots must
  // not turn a send made in this document into a retry while its admission is still in flight.
  watch(
    () =>
      storageReady && currentAgentId && live.live(currentAgentId).loaded
        ? currentAgentId
        : undefined,
    (id) => {
      if (!id || reconciled.has(id)) return
      reconciled.add(id)
      outgoing.reconcile(id, live.live(id).items, live.queue(id))
    },
  )

  // Queue and transcript changes are strings, so a streamed token does not run this. It is what
  // removes a follow-up from memory and sessionStorage once the inbox drops it.
  watch(
    () => `${echoed}\0${queueSig}`,
    () => {
      if (!currentAgentId) return
      outgoing.settle(currentAgentId, userItems, serverQueue)
    },
  )

  function caughtUp(): void {
    outgoing.settle(currentAgentId, userItems, serverQueue)
  }

  /** Failed sends still waiting. A landed steer leaves this list because `echoed` changed. */
  const failedNow = $derived.by(() => {
    const keys = echoed
    const mine = outgoing.all.filter((send) => send.agentId === currentAgentId)
    const landed = untrack(() => {
      void keys
      return landedRequestIds(userItems, mine)
    })
    return mine
      .filter((send) => send.phase === 'failed' && !landed.has(send.requestId))
      .map((send) => ({
        requestId: send.requestId,
        text: send.text,
        sending: retrying.includes(send.requestId),
      }))
  })

  /** Sends the operator's message and remembers its text for the queue. */
  async function send(text: string, whenBusy: 'steer' | 'followUp'): Promise<void> {
    const agentId = currentAgentId
    if (!agentId) return
    const requestId = crypto.randomUUID()
    const echo: OptimisticSend = {
      requestId,
      agentId,
      text,
      whenBusy,
      phase: 'sending',
      seenKeys: userItemKeys(live.live(agentId).items),
    }
    // On screen before admission. The derived drops the echo when the entry or queue row arrives.
    outgoing.add(echo)
    caughtUp()
    const outcome = await outbox.send(agentId, text, whenBusy, requestId)
    if (outcome.status === 'accepted') {
      if (whenBusy === 'followUp') {
        outgoing.patch(requestId, { submissionId: outcome.submissionId })
        caughtUp()
        announce('メッセージが受け付けられました')
      }
      return
    }
    if (outcome.status === 'failed') {
      outgoing.patch(requestId, { phase: 'failed' })
      caughtUp()
      toast('送信に失敗しました', {
        description: reasonOf(outcome.error),
        variant: 'destructive',
      })
      return
    }
    if (outcome.status === 'sending') return
    // Nothing was sent, so the text is kept to be sent as a new message, in the input when that
    // is free and in the agent's unsent list otherwise, never over a newer draft.
    outgoing.remove(requestId)
    caughtUp()
    if (!(drafts[agentId] ?? '').trim()) drafts[agentId] = text
    else unsent = [...unsent, { id: crypto.randomUUID(), agentId, text, whenBusy }]
    if (outcome.status !== 'stopped') stopped(agentId, outcome.status)
  }

  /** Messages stopped before they were sent while the input held another draft. */
  let unsent: { id: string; agentId: string; text: string; whenBusy: Outgoing['whenBusy'] }[] =
    $state([])
  const unsentNow = $derived(
    unsent
      .filter((message) => message.agentId === currentAgentId)
      .map((message) => ({ id: message.id, text: message.text })),
  )

  /** Sends an unsent message as a new one; it returns to the list if it is stopped again. */
  function sendUnsent(id: string): void {
    const message = unsent.find((each) => each.id === id)
    if (!message || message.agentId !== currentAgentId) return
    unsent = unsent.filter((each) => each.id !== id)
    void send(message.text, message.whenBusy)
  }

  /** Moves an unsent message into the input, which must be empty so no draft is lost. */
  function restoreUnsent(id: string): void {
    const message = unsent.find((each) => each.id === id)
    if (!message || message.agentId !== currentAgentId || draft.trim() !== '') return
    unsent = unsent.filter((each) => each.id !== id)
    setDraft(message.text)
  }

  function dropUnsent(id: string): void {
    unsent = unsent.filter((each) => each.id !== id)
  }

  /** Sends a failed message again under its request ID, so the agent takes it at most once. */
  async function retry(requestId: string): Promise<void> {
    const message = outgoing.all.find((send) => send.requestId === requestId)
    if (!message || message.phase !== 'failed') return
    retrying = [...retrying, requestId]
    const outcome = await outbox.retry({
      agentId: message.agentId,
      content: message.text,
      whenBusy: message.whenBusy,
      requestId: message.requestId,
    })
    retrying = retrying.filter((each) => each !== requestId)
    if (outcome.status === 'accepted') {
      outgoing.patch(requestId, { phase: 'sending', submissionId: outcome.submissionId })
      caughtUp()
      if (message.whenBusy === 'followUp') announce('メッセージが受け付けられました')
    } else if (outcome.status === 'failed') {
      toast('再送に失敗しました', {
        description: reasonOf(outcome.error),
        variant: 'destructive',
      })
    } else if (outcome.status !== 'sending' && outcome.status !== 'stopped')
      stopped(message.agentId, outcome.status)
  }

  function discard(requestId: string): void {
    unknownLabels.delete(requestId)
    outgoing.remove(requestId)
    caughtUp()
  }

  function stopped(agentId: string, status: 'unsaved' | 'unapplied' | 'stale'): void {
    if (status === 'stale') {
      reloads.reload(agentId)
      void catalogReads.refresh()
    }
    toast('送信を中止しました', {
      description:
        status === 'unsaved'
          ? '設定を保存できませんでした'
          : status === 'stale'
            ? '設定が更新されました。最新の設定を確認してから再送してください'
            : '設定がまだエージェントに反映されていません',
      variant: 'destructive',
    })
  }

  async function cancel(): Promise<void> {
    if (!currentAgentId) return
    try {
      await outbox.stop(currentAgentId, cancelRun)
    } catch (error) {
      toast('停止できませんでした', {
        description: reasonOf(error),
        variant: 'destructive',
      })
    }
  }

  async function decide({
    approvalId,
    decision,
    agentPermissions,
  }: ResolveDeferredCallRequest): Promise<void> {
    if (!currentAgentId || selected?.status !== 'active') return
    try {
      const page = approvals
      const result = await resolveApproval({
        agentId: currentAgentId,
        approvalId,
        decision,
        ...(agentPermissions && { agentPermissions }),
      })
      if (page) void readAgain(page)
      if (result.state === 'expired') toast('期限切れのため操作は反映されませんでした')
      else if (result.state !== (decision === 'approve' ? 'approved' : 'denied'))
        toast(result.state === 'approved' ? 'すでに承認されています' : 'すでに拒否されています')
    } catch (error) {
      toast('承認・拒否を反映できませんでした', {
        description: reasonOf(error),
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
          avatar: { color: 'system' as const, pose: 'idle' as const },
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
    activity: (operations?.current?.notifications ?? []).map(activityOf),
    memories: operations?.current?.memories ?? [],
    disabled: !editing || reloads.locked(currentAgentId),
    modelUnavailable: Boolean(tools.current && editing && !isSavable(tools.current, editing.draft)),
    saveConflict: editing?.conflict ?? false,
    retrySave: editing?.retryNeeded ? () => editing?.retry() : undefined,
    onresolveconflict: (keep: boolean) => editing?.resolve(keep),
  })
</script>

{#snippet composer(mobile: boolean)}
  <Composer
    bind:value={() => draft, setDraft}
    agentName={current?.displayName ?? ''}
    {running}
    queue={composerQueue}
    {mobile}
    focusToken={currentAgentId ?? ''}
    unavailable={refusal}
    failed={failedNow}
    onretry={(requestId) => void retry(requestId)}
    ondiscard={discard}
    unsent={unsentNow}
    onsendunsent={sendUnsent}
    onrestoreunsent={restoreUnsent}
    ondropunsent={dropUnsent}
    onsend={(text) => void send(text, 'steer')}
    onqueue={(text) => void send(text, 'followUp')}
    oncancel={() => void cancel()}
  />
{/snippet}

<!-- A failed background refresh keeps the last registry: only a first read that failed blocks the page. -->
<svelte:window onpagehide={caughtUp} />

{#if registry.error && !registry.current}
  <main class="grid min-h-dvh place-items-center p-6">
    <Empty.Root class="max-w-md">
      <Empty.Media><Unplug strokeWidth={1.75} aria-hidden="true" /></Empty.Media>
      <Empty.Title>エージェントに接続できません</Empty.Title>
      <Empty.Description>
        サービスバインディング AGENT_SERVICE と agents Worker が動作しているか確認してください。
      </Empty.Description>
      <Empty.Content>
        <Button size="sm" variant="secondary" onclick={() => void registryReads.refresh()}>
          再試行
        </Button>
      </Empty.Content>
    </Empty.Root>
  </main>
{:else if registry.current && !mainAgentId}
  {@const missing = firstAgent.current}
  {@const ready = missing?.length === 0}
  <main class="grid min-h-dvh place-items-center p-6">
    <Empty.Root class="max-w-md">
      <Empty.Media><Bird strokeWidth={1.75} aria-hidden="true" /></Empty.Media>
      <Empty.Title>エージェントはまだいません</Empty.Title>
      {#if firstAgent.error}
        <Empty.Description>作成に必要な認証情報を確認できませんでした。</Empty.Description>
      {:else if !missing}
        <Empty.Description>作成に必要な認証情報を確認しています。</Empty.Description>
      {:else if !ready}
        <Empty.Description>
          {missing.join('、')} の認証情報を登録すると、最初のエージェントを作成できます。
        </Empty.Description>
      {/if}
      <Empty.Content>
        {#if firstAgent.error}
          <Button size="sm" variant="secondary" onclick={() => void seedReads.refresh()}
            >再試行</Button
          >
        {:else if ready}
          <Button size="sm" disabled={creatingFirst} onclick={() => void createFirst()}>
            最初のエージェントを作成
          </Button>
        {:else if missing}
          <Button
            size="sm"
            variant="secondary"
            onclick={() => void openSettings({ section: 'credentials' })}
          >
            認証情報を登録
          </Button>
        {/if}
      </Empty.Content>
    </Empty.Root>
  </main>
{:else if !registry.current}
  <!-- The same columns as the loaded screen, so the conversation does not appear by pushing the panes. -->
  <div data-slot="workspace" class="flex h-dvh overflow-hidden bg-background" aria-busy="true">
    <div data-slot="sidebar" class="hidden h-full w-sidebar shrink-0 bg-sidebar lg:block"></div>
    <main class="flex min-w-0 flex-1 flex-col">
      <header class="flex h-14 shrink-0 items-center border-b px-4 lg:hidden">
        <Skeleton class="h-4 w-24" />
      </header>
      <div class="flex min-h-0 flex-1 flex-col justify-end gap-3 p-4 lg:px-10 lg:pt-12">
        <span class="sr-only" role="status">読み込んでいます</span>
        <div class="mx-auto flex w-full max-w-conversation flex-col gap-3">
          <Skeleton class="ms-auto h-10 w-2/5 rounded-3xl" />
          <Skeleton class="h-16 w-3/5 max-w-message rounded-2xl" />
        </div>
      </div>
      <div class="shrink-0 px-3 pt-1 pb-safe lg:px-10 lg:pt-4">
        <Skeleton class="mx-auto h-12 w-full max-w-composer rounded-3xl" />
      </div>
    </main>
    <div data-slot="profile-panel" class="hidden h-full w-panel shrink-0 border-s xl:block"></div>
  </div>
{:else}
  <Workspace
    agents={agentsNow}
    {mainAgentId}
    account={{ name: registry.current?.operator.email ?? '' }}
    bind:currentAgentId={() => currentAgentId, choose}
    {profile}
    bind:provider={() => editing?.draft.provider ?? '', chooseProvider}
    bind:model={
      () => editing?.draft.modelId ?? '',
      (modelId) => {
        if (editing) change({ ...editing.draft, modelId })
      }
    }
    bind:tools={
      () => editing?.draft.tools ?? [],
      (next) => {
        if (editing) change({ ...editing.draft, tools: next })
      }
    }
    {composer}
    peek={running && draft.trim() !== ''}
    flights={live.flights}
    onland={live.land}
    onsettings={() => void openSettings()}
  >
    {#if currentAgentId}
      <Transcript
        live={live.live(currentAgentId)}
        agents={agentsNow}
        agentId={currentAgentId}
        optimistic={optimistic.map((echo) => ({
          requestId: echo.requestId,
          text: echo.text,
          phase: retrying.includes(echo.requestId) ? 'sending' : echo.phase,
        }))}
        approvals={pendingApprovals}
        readOnly={selected?.status !== 'active'}
        onresolve={(request) => void decide(request)}
      />
      {#if approvals?.current?.nextCursor}
        <p class="mt-3 text-sm text-muted-foreground">
          ほかにも承認待ちの操作があります。表示中の操作に応答すると続きが表示されます。
        </p>
      {/if}
      <!-- At the end, where the reader is; a live region from the start, so later notices are read. -->
      <div role="status" class="mt-3 flex flex-col gap-3">
        {#if disconnected && readable && !snapshots.has(readable)}
          <Callout.Root>
            <Unplug aria-hidden="true" />
            <Callout.Title>会話の更新が途切れています</Callout.Title>
            <Callout.Description>再接続を待っています。</Callout.Description>
          </Callout.Root>
        {/if}
        {#if details?.error || tools.error}
          <Callout.Root variant="destructive">
            <Callout.Title>設定を読み込めませんでした</Callout.Title>
            <Callout.Description>
              読み込めるまで、モデルと機能は変更できません。
            </Callout.Description>
            <div class="col-start-2 mt-2">
              <Button
                size="sm"
                variant="secondary"
                onclick={() => {
                  if (currentAgentId && details?.error) void detailReads.refresh(currentAgentId)
                  if (tools.error) void catalogReads.refresh()
                }}>再読み込み</Button
              >
            </div>
          </Callout.Root>
        {/if}
        {#if approvals?.error}
          <Callout.Root variant="destructive">
            <Callout.Title>承認待ちの操作を読み込めませんでした</Callout.Title>
            <Callout.Description>{reasonOf(approvals.error)}</Callout.Description>
            <div class="col-start-2 mt-2">
              <Button
                size="sm"
                variant="secondary"
                onclick={() => {
                  if (approvals) void readAgain(approvals)
                }}>再読み込み</Button
              >
            </div>
          </Callout.Root>
        {/if}
      </div>
    {/if}
  </Workspace>
{/if}
<Toaster />
