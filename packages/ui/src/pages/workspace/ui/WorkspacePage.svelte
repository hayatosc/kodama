<script lang="ts">
  import { afterNavigate, beforeNavigate, goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { Bird, Unplug } from '@lucide/svelte'
  import { onDestroy } from 'svelte'
  import { activityOf } from '#entities/activity/index.js'
  import { Composer } from '#features/compose-message/index.js'
  import {
    parseSettingsHash,
    settingsHash,
    type SettingsRoute,
  } from '#shared/lib/settings-route.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Empty from '#shared/ui/empty/index.js'
  import { toast, Toaster } from '#shared/ui/toast/index.js'
  import {
    agentDetails,
    cancelRun,
    catalog,
    resolveApproval,
    saveSettings,
    sendInput,
    workspace,
  } from '../api/workspace.remote.js'
  import {
    editOf,
    isSavable,
    mainAgentOf,
    modelFor,
    modelOptions,
    parseAgentFrame,
    providerOptions,
    reconnectDelay,
    sameEdit,
    selectedAgentOf,
    sendRefusal,
    sidebarRows,
    streamKeyOf,
    toolRows,
    type SettingsEdit,
  } from '../model/connect.js'
  import { createLiveWorkspace } from '../model/live.svelte.js'
  import { createOutbox, createSaveQueue } from '../model/outbox.js'
  import Transcript from './Transcript.svelte'
  import Workspace from './Workspace.svelte'
  import type { AgentTool } from '#widgets/profile-panel/index.js'

  /** How often the registry rows and unread counts are read again. */
  const REGISTRY_REFRESH_MS = 30_000
  /** How long the details wait after the last edit before saving it as a version. */
  const SAVE_DELAY_MS = 600

  const registry = workspace()
  const tools = catalog()

  const summaries = $derived(registry.current?.agents ?? [])
  const mainAgentId = $derived(mainAgentOf(summaries))
  const rows = $derived(sidebarRows(summaries, registry.current?.unread ?? {}, mainAgentId))
  let chosenAgentId: string | undefined = $state()
  const currentAgentId = $derived(selectedAgentOf(rows, chosenAgentId, mainAgentId))
  // Approvals are read with the details, not streamed, so a deferred call shows up only when the
  // open agent's details are read again.
  const live = createLiveWorkspace(
    () => rows,
    Date.now,
    (agentId) => {
      if (agentId === currentAgentId) void agentDetails(agentId).refresh()
    },
  )
  onDestroy(() => live.dispose())
  const details = $derived(currentAgentId ? agentDetails(currentAgentId) : undefined)
  const agentsNow = $derived(live.agents)
  const current = $derived(agentsNow.find((agent) => agent.agentId === currentAgentId))
  const running = $derived(currentAgentId ? live.live(currentAgentId).running : false)
  const refusal = $derived(sendRefusal(summaries.find((agent) => agent.agentId === currentAgentId)))

  let draft = $state('')
  let provider = $state('')
  let model = $state('')
  let agentTools: AgentTool[] = $state([])
  /** The settings as last loaded or saved; an edit that differs from it is saved. */
  let saved: { agentId: string; version: number; edit: SettingsEdit } | undefined = $state()

  // Every working agent's events arrive on one stream; a new set of agents opens a new one.
  const streamKey = $derived(streamKeyOf(summaries))
  $effect(() => {
    if (!streamKey) return
    let source: EventSource | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let wait = 0
    const open = () => {
      const openedAt = Date.now()
      const opened = new EventSource('/api/events')
      source = opened
      opened.addEventListener('agent', (message) => {
        const frame = parseAgentFrame(message.data)
        if (frame) live.dispatch(frame.agentId, frame.event)
      })
      // The browser would reconnect at a fixed pace; a stream that keeps failing backs off.
      opened.addEventListener('error', () => {
        opened.close()
        wait = reconnectDelay(wait, Date.now() - openedAt)
        retry = setTimeout(open, wait)
      })
    }
    open()
    return () => {
      clearTimeout(retry)
      source?.close()
    }
  })

  $effect(() => {
    const timer = setInterval(() => void registry.refresh(), REGISTRY_REFRESH_MS)
    return () => clearInterval(timer)
  })

  // Load the editable settings when another agent or a newer version arrives.
  $effect(() => {
    const loaded = details?.current
    const catalogNow = tools.current
    if (!loaded || !catalogNow || !currentAgentId) return
    const version = loaded.config.version
    if (saved?.agentId === currentAgentId) {
      if (saved.version >= version) return
      // An edit not saved yet stays; its save meets the newer version and reports the conflict.
      if (!sameEdit({ provider, modelId: model, tools: agentTools }, saved.edit)) return
    }
    const rowsNow = toolRows(catalogNow, loaded.config.settings)
    provider = loaded.config.settings.model.provider
    model = loaded.config.settings.model.modelId
    agentTools = rowsNow
    saved = {
      agentId: currentAgentId,
      version,
      edit: structuredClone(editOf(loaded.config.settings, rowsNow)),
    }
  })

  const saves = createSaveQueue()

  // Save an edit of the model or the tools as a new version, once the operator pauses.
  $effect(() => {
    const base = saved
    const catalogNow = tools.current
    const edit: SettingsEdit = { provider, modelId: model, tools: agentTools }
    if (!base || !catalogNow || base.agentId !== currentAgentId || sameEdit(edit, base.edit)) return
    if (!isSavable(catalogNow, edit, base.edit)) return
    const snapshot = structuredClone($state.snapshot(edit))
    return saves.schedule(async () => {
      try {
        const result = await saveSettings({
          agentId: base.agentId,
          expectedVersion: base.version,
          provider: snapshot.provider,
          modelId: snapshot.modelId,
          tools: snapshot.tools.map((tool) => ({ ...tool })),
        })
        // A save that finishes after another agent's settings were loaded leaves them alone.
        if (saved === base)
          saved = { agentId: base.agentId, version: result.version, edit: snapshot }
        return true
      } catch (error) {
        toast('設定を保存できませんでした', {
          description: error instanceof Error ? error.message : String(error),
          variant: 'destructive',
        })
        if (saved === base) saved = undefined
        void agentDetails(base.agentId).refresh()
        return false
      }
    }, SAVE_DELAY_MS)
  })

  // Leaving the workspace or the agent saves an edit still waiting for its delay instead of
  // dropping it.
  beforeNavigate(() => saves.flush())

  // The settings dialog writes versions, names, and credentials this page does not watch, so
  // closing it reads them again; otherwise the next edit here starts from a stale version.
  afterNavigate(({ from, to }) => {
    if (!from || parseSettingsHash(from.url.hash) === undefined) return
    if (!to || parseSettingsHash(to.url.hash) !== undefined) return
    void registry.refresh()
    if (currentAgentId) settle(currentAgentId)
  })

  /** The agent whose settings stay locked until they are read again, so no edit starts stale. */
  let settling: string | undefined = $state()
  let settleRetry: ReturnType<typeof setTimeout> | undefined
  /** Numbers the reads, so only the latest one unlocks or retries. */
  let settleRun = 0
  onDestroy(() => clearTimeout(settleRetry))

  /** Reads `agentId`'s details again, retrying with backoff, and unlocks its settings after. */
  function settle(agentId: string, wait = 0): void {
    clearTimeout(settleRetry)
    const run = ++settleRun
    settling = agentId
    agentDetails(agentId)
      .refresh()
      .then(
        () => {
          if (run === settleRun) settling = undefined
        },
        (error: unknown) => {
          if (run !== settleRun) return
          if (wait === 0)
            toast('最新の設定を読めませんでした', {
              description: error instanceof Error ? error.message : String(error),
              variant: 'destructive',
            })
          const next = reconnectDelay(wait, 0)
          settleRetry = setTimeout(() => settle(agentId, next), next)
        },
      )
  }

  /** Opens the settings dialog over the workspace; closing it goes back to this entry. */
  function openSettings(route: SettingsRoute = {}): void {
    void goto(resolve(`/${settingsHash(route)}`), {
      reset: false,
      state: { settingsOpened: true },
    })
  }

  function choose(agentId: string | undefined): void {
    saves.flush()
    chosenAgentId = agentId
  }

  /** A provider is chosen together with one of its models, never with another provider's. */
  function chooseProvider(next: string): void {
    provider = next
    if (tools.current) model = modelFor(tools.current, next, model, saved?.edit)
  }

  // A message runs under the settings the pane shows, so it waits for their saves.
  const outbox = createOutbox(
    () => saves.settle(),
    (message) => sendInput(message),
  )

  /** Sends the operator's message and remembers its text for the queue. */
  async function send(text: string, whenBusy: 'steer' | 'followUp'): Promise<void> {
    const agentId = currentAgentId
    if (!agentId) return
    const outcome = await outbox.send(agentId, text, whenBusy)
    if (outcome.status === 'accepted') {
      live.remember(agentId, outcome.submissionId, text)
      return
    }
    if (currentAgentId === agentId && draft === '') draft = text
    if (outcome.status === 'unsaved') {
      toast('メッセージは送っていません', {
        description:
          '設定を保存できなかったため、送る前に止めました。設定を確かめてから送り直してください',
        variant: 'destructive',
      })
      return
    }
    toast('送信できませんでした', {
      description: outcome.error instanceof Error ? outcome.error.message : String(outcome.error),
      variant: 'destructive',
    })
  }

  async function cancel(): Promise<void> {
    if (!currentAgentId) return
    try {
      await cancelRun(currentAgentId)
    } catch (error) {
      toast('止められませんでした', {
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
    }
  }

  async function decide(approvalId: string, decision: 'approve' | 'deny'): Promise<void> {
    if (!currentAgentId) return
    try {
      await resolveApproval({ agentId: currentAgentId, approvalId, decision })
    } catch (error) {
      toast('承認を記録できませんでした', {
        description: error instanceof Error ? error.message : String(error),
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
    tasks: details?.current?.tasks ?? [],
    providers: tools.current ? providerOptions(tools.current) : [],
    models: tools.current ? modelOptions(tools.current, provider, saved?.edit) : [],
    activity: (details?.current?.notifications ?? []).map(activityOf),
    memories: details?.current?.memories ?? [],
    disabled: settling !== undefined && settling === currentAgentId,
  })
</script>

{#snippet composer(mobile: boolean)}
  <Composer
    bind:value={draft}
    agentName={current?.displayName ?? ''}
    {running}
    queue={currentAgentId ? live.queue(currentAgentId) : []}
    {mobile}
    unavailable={refusal}
    onsend={(text) => void send(text, 'steer')}
    onqueue={(text) => void send(text, 'followUp')}
    oncancel={() => void cancel()}
  />
{/snippet}

{#if registry.error}
  <main class="grid min-h-dvh place-items-center p-6">
    <Empty.Root class="max-w-md">
      <Empty.Media><Unplug strokeWidth={1.75} aria-hidden="true" /></Empty.Media>
      <Empty.Title>エージェントに接続できません</Empty.Title>
      <Empty.Description>
        サービスバインディング AGENT_SERVICE と agents Worker が動いているかを確かめてください。
      </Empty.Description>
      <Empty.Content>
        <Button size="sm" variant="secondary" onclick={() => void registry.refresh()}>
          もう一度試す
        </Button>
      </Empty.Content>
    </Empty.Root>
  </main>
{:else if registry.current && !mainAgentId}
  <main class="grid min-h-dvh place-items-center p-6">
    <Empty.Root class="max-w-md">
      <Empty.Media><Bird strokeWidth={1.75} aria-hidden="true" /></Empty.Media>
      <Empty.Title>エージェントはまだいません</Empty.Title>
      <Empty.Description>
        認証情報を登録してから
        <code class="mono-sm">pnpm agent seed --credential &lt;id&gt;</code> を実行してください。
      </Empty.Description>
      <Empty.Content>
        <Button
          size="sm"
          variant="secondary"
          onclick={() => openSettings({ section: 'credentials' })}
        >
          設定を開く
        </Button>
      </Empty.Content>
    </Empty.Root>
  </main>
{:else}
  <Workspace
    agents={agentsNow}
    {mainAgentId}
    account={{ name: registry.current?.operator.email ?? '' }}
    bind:currentAgentId={() => currentAgentId, choose}
    {profile}
    bind:provider={() => provider, chooseProvider}
    bind:model
    bind:tools={agentTools}
    {composer}
    peek={running && draft.trim() !== ''}
    flights={live.flights}
    onland={live.land}
    onsettings={() => openSettings()}
    onnewagent={() => openSettings({ section: 'agents', newAgent: true })}
  >
    {#if currentAgentId}
      <Transcript
        live={live.live(currentAgentId)}
        agents={agentsNow}
        approvals={details?.current?.approvals ?? []}
        onresolve={(approvalId, decision) => void decide(approvalId, decision)}
      />
    {/if}
  </Workspace>
{/if}
<Toaster />
