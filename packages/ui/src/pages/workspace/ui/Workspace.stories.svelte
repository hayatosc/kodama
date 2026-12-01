<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import Workspace from './Workspace.svelte'

  /** Storybook viewports at the three widths the screen is drawn for. */
  const viewports = {
    desktop: { name: 'Desktop', styles: { width: '1440px', height: '900px' }, type: 'desktop' },
    tablet: { name: 'Tablet', styles: { width: '1100px', height: '820px' }, type: 'tablet' },
    phone: { name: 'Phone', styles: { width: '375px', height: '760px' }, type: 'mobile' },
  } as const

  const { Story } = defineMeta({
    title: 'Screens/Workspace',
    component: Workspace,
    parameters: {
      layout: 'fullscreen',
      viewport: { options: viewports },
      docs: {
        description: {
          component:
            'The whole screen, one layout that changes with the width, drawn from what `AgentService` returns: the registry rows (`listAgents`), each agent’s events (`subscribe`), notifications, reservations, memories, settings, and calls waiting for approval. From 1280px it is three panes: the agent list (280px), the conversation with the Composer at the bottom, and the agent’s details (320px). From 1024px the details fold into a drawer opened by the info button at the top end of the conversation. Below 1024px one pane shows at a time: the list under a 「Kodama」 heading, or the conversation under an app bar with a back button; the details open as a sheet from the bottom. The registry has no main agent; the operator picks one in the UI. Sources: `design/components/Workspace`, `design/components/Mobile`, `design/components/WorkspaceLive`.',
        },
      },
    },
  })
</script>

<script lang="ts">
  import { onDestroy } from 'svelte'
  import { Composer } from '#features/compose-message/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import {
    assistantEntry,
    block,
    event,
    peerEntry,
    scheduledEntry,
    toolResultEntry,
    userEntry,
  } from '#testing/events.js'
  import {
    account,
    activity,
    agents as registryRows,
    ids,
    mainAgentId,
    memories,
    models,
    now,
    pendingApproval,
    profileOf,
    providers,
    tasks,
    tools,
  } from '#testing/workspace.js'
  import { createLiveWorkspace } from '../model/live.svelte.js'
  import Transcript from './Transcript.svelte'
  import type { AgentEvent, DeferredCallView } from '@kodama/agents/protocol'

  /** The registry; pausing an agent changes its row, as `listAgents` would report. */
  let registry = $state(registryRows.map((row) => ({ ...row, avatar: { ...row.avatar } })))
  const live = createLiveWorkspace(() => registry)
  onDestroy(() => live.dispose())

  let currentAgentId: string = $state(mainAgentId)
  let draft = $state('')
  let provider = $state('anthropic')
  let model = $state('claude-sonnet-5-5')
  let agentTools = $state(tools.map((tool) => ({ ...tool })))
  let approvals: DeferredCallView[] = $state([])

  /** The latest events, as the bar above the live story streams them. */
  let log: { id: number; type: string; note: string }[] = $state([])
  let nextLog = 0
  let nextEntry = 100
  let nextSubmission = 10
  let busy = $state(false)

  /** Dispatches an event to an agent and writes its name in the bar. */
  function emit(agentId: string, item: AgentEvent, note = ''): void {
    live.dispatch(agentId, item)
    const name =
      item.type === 'entry_appended' || item.type === 'message_end' ? item.entry.kind : item.type
    if (item.type === 'message_update' || item.type === 'message_start') return
    log = [...log, { id: nextLog++, type: name, note }].slice(-3)
  }

  const wait = (ms: number) =>
    new Promise((resolve) =>
      setTimeout(resolve, matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : ms),
    )

  /** Streams text into a reply as `message_update` text deltas. */
  async function write(agentId: string, text: string): Promise<void> {
    emit(agentId, event.messageStart())
    for (const char of Array.from(text)) {
      emit(agentId, event.text(char))
      await wait(30)
    }
    emit(agentId, event.messageEnd(assistantEntry(nextEntry++, [block.text(text)])), '返答')
  }

  /** The main agent's conversation so far, as a snapshot when the screen attaches. */
  function seed(): void {
    live.dispatch(
      ids.kodama,
      event.snapshot([
        userEntry(1, 'Durable Objects のアラーム、来週の発表用にまとめておいて'),
        assistantEntry(2, [
          block.thinking('research に論文側を頼んでくる。'),
          block.toolCall('c1', 'contact_agent', {
            target: 'research',
            message: '論文側の調査をお願い',
          }),
        ]),
        toolResultEntry(
          3,
          'c1',
          'contact_agent',
          '関連する論文を3件見つけました。要約を添えて返します。',
          {
            durationMs: 38_000,
          },
        ),
        assistantEntry(4, [
          block.text(
            'ここまでの材料でざっくり骨組みを作りました。\n\n1オブジェクト1アラーム：setAlarm() で次の時刻を上書きする。少なくとも1回：失敗すると指数バックオフで再実行される。\n\n明日の朝 9 時に、公式の変更履歴と突き合わせた版を出します。',
          ),
        ]),
      ]),
    )
    live.dispatch(ids.kodama, event.runStart(1))
    live.dispatch(ids.kodama, event.messageStart())
    live.dispatch(ids.kodama, event.thinking('公式の変更履歴と突き合わせ中'))
    live.remember(3, '出典のURLも添えて')
    live.remember(4, '最後に3行で要約して')
    live.dispatch(ids.kodama, event.inbox(3, 4))
  }
  seed()

  /** Starts a run on the main agent unless one is going. */
  function ensureRun(): number {
    const submission = nextSubmission++
    if (!live.live(ids.kodama).running) emit(ids.kodama, event.runStart(submission), 'Kodama')
    return submission
  }

  /** Each control is one real sequence of events. */
  const actions = {
    /** Typing while the agent runs, then Tab: a follow-up the agent holds behind the run. */
    async typing() {
      ensureRun()
      currentAgentId = ids.kodama
      for (const char of Array.from('アラームの再試行についても書いて')) {
        draft += char
        await wait(70)
      }
      await wait(600)
      const submission = nextSubmission++
      live.remember(submission, draft)
      draft = ''
      emit(
        ids.kodama,
        event.inbox(...live.queue(ids.kodama).map((item) => item.submissionId), submission),
        'followUp',
      )
    },
    /** A tool call from start to result. */
    async tool() {
      ensureRun()
      const callId = `t${nextEntry}`
      const args = { query: 'Durable Objects alarm retry', limit: 5 }
      emit(
        ids.kodama,
        event.messageEnd(assistantEntry(nextEntry++, [block.toolCall(callId, 'web_search', args)])),
      )
      emit(ids.kodama, event.toolStart(callId, 'web_search', args), 'web_search')
      await wait(2600)
      const result =
        '1. Alarms · Cloudflare Durable Objects docs\n2. Durable Objects: alarm retries and backoff\n3. Alarm API reference'
      emit(
        ids.kodama,
        event.toolEnd(
          callId,
          'web_search',
          toolResultEntry(nextEntry++, callId, 'web_search', result, { durationMs: 2600 }),
        ),
        '3 件',
      )
    },
    /** A reply written out, then the submission done and the run over. */
    async reply() {
      const submission = ensureRun()
      await write(
        ids.kodama,
        'アラームは1オブジェクトに1つ。失敗すると再実行されるから、Kodama は中断した run の復旧にも使っている。',
      )
      emit(ids.kodama, event.done(submission, 1, nextEntry - 1), 'done')
      emit(ids.kodama, event.runEnd(submission))
      emit(ids.kodama, event.inbox())
    },
    /** The input ends without an answer. */
    async unanswered() {
      const submission = ensureRun()
      await wait(600)
      emit(ids.kodama, event.unanswered(submission, 'overflow'), 'overflow')
      emit(ids.kodama, event.runEnd(submission))
    },
    /** Stop: `cancel` ends the run and withdraws the queue. */
    async cancel() {
      const submission = ensureRun()
      await wait(800)
      emit(ids.kodama, event.unanswered(submission, 'aborted'), 'cancel')
      emit(ids.kodama, event.runEnd(submission))
      emit(ids.kodama, event.inbox())
    },
    /** `contact_agent`: a letter to research, its run on the request, and the answer back. */
    async contact() {
      ensureRun()
      const callId = `c${nextEntry}`
      const args = { target: 'research', message: 'アラームの再試行の論文を探して' }
      emit(
        ids.kodama,
        event.messageEnd(
          assistantEntry(nextEntry++, [block.toolCall(callId, 'contact_agent', args)]),
        ),
      )
      emit(ids.kodama, event.toolStart(callId, 'contact_agent', args), '→ research')
      await wait(900)
      const request = nextSubmission++
      emit(ids.research, event.runStart(request), 'research')
      emit(ids.research, event.entry(peerEntry(nextEntry++, ids.kodama, 1, args.message)), 'hop 1')
      await write(ids.research, '再試行と指数バックオフの論文を2件見つけました。')
      emit(ids.research, event.done(request, 1, nextEntry - 1), 'research')
      emit(ids.research, event.runEnd(request))
      await wait(300)
      emit(
        ids.kodama,
        event.toolEnd(
          callId,
          'contact_agent',
          toolResultEntry(
            nextEntry++,
            callId,
            'contact_agent',
            '再試行と指数バックオフの論文を2件見つけました。',
            { durationMs: 4200 },
          ),
        ),
        'research から返信',
      )
    },
    /** A call deferred for approval: its policy is 確認. */
    async approval() {
      ensureRun()
      const callId = `x${nextEntry}`
      const args = { language: 'python', code: 'print(sum(range(10)))' }
      emit(
        ids.kodama,
        event.messageEnd(
          assistantEntry(nextEntry++, [block.toolCall(callId, 'execute_code', args)]),
        ),
      )
      emit(ids.kodama, event.toolStart(callId, 'execute_code', args), 'execute_code')
      await wait(500)
      const deferred = JSON.stringify({
        status: 'deferred',
        approvalId: 'approval-1',
        toolName: 'execute_code',
      })
      emit(
        ids.kodama,
        event.toolEnd(
          callId,
          'execute_code',
          toolResultEntry(nextEntry++, callId, 'execute_code', deferred),
        ),
        'deferred',
      )
      approvals = [
        { ...pendingApproval, createdAt: Date.now(), expiresAt: Date.now() + 86_400_000 },
      ]
    },
    /** A reservation wakes scheduler: it stretches, writes, and goes back to sleep. */
    async alarm() {
      const submission = nextSubmission++
      emit(ids.scheduler, event.runStart(submission), 'scheduler')
      emit(ids.scheduler, event.entry(scheduledEntry(nextEntry++, 'task-morning', Date.now())))
      await wait(1200)
      await write(ids.scheduler, '朝のまとめを送りました。')
      emit(ids.scheduler, event.done(submission, 1, nextEntry - 1), 'scheduler')
      emit(ids.scheduler, event.runEnd(submission))
    },
    /** Pausing or resuming writer changes its registry row; `listAgents` reports it. */
    async pause() {
      registry = registry.map((row) =>
        row.agentId === ids.writer
          ? row.status === 'paused'
            ? {
                ...row,
                status: 'live',
                avatar: { ...row.avatar, pose: 'idle' },
                latest: '再開しました',
              }
            : {
                ...row,
                status: 'paused',
                avatar: { ...row.avatar, pose: 'paused' },
                latest: '一時停止中',
              }
          : row,
      )
      const row = registry.find((item) => item.agentId === ids.writer)
      log = [
        ...log,
        {
          id: nextLog++,
          type: 'listAgents',
          note: `writer → ${row?.status === 'paused' ? 'paused' : 'active'}`,
        },
      ].slice(-3)
    },
    /** The whole story in order. */
    async story() {
      for (const name of ['typing', 'tool', 'contact', 'reply', 'approval', 'alarm'] as const) {
        await actions[name]()
        await wait(600)
      }
    },
  }

  async function run(name: keyof typeof actions): Promise<void> {
    if (busy) return
    busy = true
    try {
      await actions[name]()
    } finally {
      busy = false
    }
  }

  const controls: { group: string; items: { name: keyof typeof actions; label: string }[] }[] = [
    {
      group: 'ユーザー',
      items: [
        { name: 'typing', label: '入力する' },
        { name: 'cancel', label: '止める' },
      ],
    },
    {
      group: '実行',
      items: [
        { name: 'tool', label: 'ツールを使う' },
        { name: 'reply', label: '返答を書く' },
        { name: 'unanswered', label: '答えられない' },
        { name: 'approval', label: '承認を求める' },
      ],
    },
    {
      group: '他',
      items: [
        { name: 'contact', label: '依頼を送る' },
        { name: 'alarm', label: '予約で起動' },
        { name: 'pause', label: '一時停止' },
      ],
    },
  ]

  const agentsNow = $derived(live.agents)
  const current = $derived(agentsNow.find((agent) => agent.agentId === currentAgentId))
  const running = $derived(live.live(currentAgentId).running)
  const profile = $derived({
    agent: current
      ? profileOf(current)
      : {
          displayName: '',
          status: 'live' as const,
          avatar: { color: 'system' as const, pose: 'idle' as const },
        },
    tasks: currentAgentId === mainAgentId ? tasks : [],
    providers,
    models,
    activity: currentAgentId === mainAgentId ? activity : [],
    memories: currentAgentId === mainAgentId ? memories : [],
  })
</script>

{#snippet composer(mobile: boolean)}
  <Composer
    bind:value={draft}
    agentName={current?.displayName ?? ''}
    {running}
    queue={live.queue(currentAgentId)}
    {mobile}
    onsend={(text) => {
      emit(currentAgentId, event.entry(userEntry(nextEntry++, text)), running ? 'steer' : 'send')
    }}
    onqueue={(text) => {
      const submission = nextSubmission++
      live.remember(submission, text)
      emit(
        currentAgentId,
        event.inbox(...live.queue(currentAgentId).map((item) => item.submissionId), submission),
        'followUp',
      )
    }}
    oncancel={() => run('cancel')}
  />
{/snippet}

{#snippet screen(args: { pane?: 'list' | 'conversation'; detailsOpen?: boolean; class?: string })}
  <Workspace
    agents={agentsNow}
    {mainAgentId}
    {account}
    bind:currentAgentId
    {profile}
    bind:provider
    bind:model
    bind:tools={agentTools}
    pane={args.pane}
    detailsOpen={args.detailsOpen}
    {composer}
    peek={running && draft.trim() !== ''}
    flights={live.flights}
    onland={live.land}
    {now}
    class={args.class}
  >
    <Transcript
      live={live.live(currentAgentId)}
      agents={agentsNow}
      {approvals}
      onresolve={(approvalId, decision) => {
        approvals = approvals.map((call) =>
          call.approvalId === approvalId
            ? { ...call, state: decision === 'approve' ? 'approved' : 'denied' }
            : call,
        )
      }}
    />
  </Workspace>
{/snippet}

<Story name="Default" asChild>
  {@render screen({})}
</Story>

<Story
  name="Desktop"
  asChild
  globals={{ viewport: { value: 'desktop', isRotated: false } }}
  parameters={{
    docs: { description: { story: 'From 1280px: the list, the conversation, and the details.' } },
  }}
>
  {@render screen({})}
</Story>

<Story
  name="Tablet"
  asChild
  globals={{ viewport: { value: 'tablet', isRotated: false } }}
  parameters={{
    docs: {
      description: {
        story: 'From 1024px to 1279px: the details fold into a drawer opened by the info button.',
      },
    },
  }}
>
  {@render screen({})}
</Story>

<Story
  name="Phone list"
  asChild
  globals={{ viewport: { value: 'phone', isRotated: false } }}
  parameters={{
    docs: { description: { story: 'Below 1024px: the agent list as a screen of its own.' } },
  }}
>
  {@render screen({ pane: 'list' })}
</Story>

<Story
  name="Phone conversation"
  asChild
  globals={{ viewport: { value: 'phone', isRotated: false } }}
  parameters={{
    docs: {
      description: {
        story:
          'The conversation under an app bar; typing while the agent runs offers 「キューに追加」 in place of Tab.',
      },
    },
  }}
>
  {@render screen({ pane: 'conversation' })}
</Story>

<Story
  name="Phone details"
  asChild
  globals={{ viewport: { value: 'phone', isRotated: false } }}
  parameters={{
    docs: {
      description: {
        story: 'The details as a sheet from the bottom; the scrim, ×, and Esc close it.',
      },
    },
  }}
>
  {@render screen({ pane: 'conversation', detailsOpen: true })}
</Story>

<Story
  name="Live"
  asChild
  globals={{ viewport: { value: 'desktop', isRotated: false } }}
  parameters={{
    docs: {
      description: {
        story:
          'The same screen driven by events (design/components/WorkspaceLive). Each button plays one real sequence of `subscribe` events, named in the bar as they arrive: typing during a run and Tab (`inbox_update`), a tool call (`tool_execution_start`, `_end`), a reply (`message_update`, `submission`, `run_end`), an unanswered input, a cancel, a request to research (a letter out on `contact_agent`, research’s run on `kodama.agent-message`, and the letter back when the call returns), a call deferred for approval, a reservation waking scheduler (`kodama.scheduled-message`), and pausing writer (its registry row). The birds’ poses follow from the events alone.',
      },
    },
  }}
>
  <div class="flex h-dvh flex-col">
    <div class="z-30 flex flex-wrap items-center gap-1.5 border-b bg-background px-4 py-3">
      {#each controls as control, index (control.group)}
        {#if index > 0}<span class="mx-1 h-5 w-px bg-border" aria-hidden="true"></span>{/if}
        <span class="me-0.5 text-xs text-muted-foreground">{control.group}</span>
        {#each control.items as item (item.name)}
          <Button variant="secondary" size="sm" disabled={busy} onclick={() => run(item.name)}
            >{item.label}</Button
          >
        {/each}
      {/each}
      <Button size="sm" class="ms-auto" disabled={busy} onclick={() => run('story')}
        >▶ 通しで見る</Button
      >
    </div>
    <div
      role="log"
      aria-label="イベント"
      class="flex min-h-8 items-center gap-3.5 overflow-hidden border-b bg-muted px-4 font-mono text-xs whitespace-nowrap text-muted-foreground"
    >
      {#each log as line, index (line.id)}
        {#if index > 0}<span aria-hidden="true">→</span>{/if}
        <span
          ><b class="font-semibold text-foreground">{line.type}</b>{line.note
            ? `　${line.note}`
            : ''}</span
        >
      {/each}
    </div>
    {@render screen({ class: 'h-auto min-h-0 flex-1' })}
  </div>
</Story>
