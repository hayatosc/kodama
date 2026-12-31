<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import Workspace from './Workspace.svelte'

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
            'The whole screen, one layout that changes with the width, drawn from what `AgentService` returns: the registry rows (`listAgents`), each agent’s events (`subscribe`), notifications, reservations, memories, settings, and calls waiting for approval. From 1280px it is three panes: the agent list (280px), the conversation with the Composer at the bottom, and the agent’s details (320px). From 1024px the details fold into a drawer opened by the info button at the top end of the conversation. Below 1024px one pane shows at a time: the list under a 「Kodama」 heading, or the conversation under an app bar with a back button; the details open as a sheet from the bottom. The registry has no main agent; the operator picks one in the UI.',
        },
      },
    },
  })
</script>

<script lang="ts">
  import { expect, fn, spyOn, userEvent, waitFor } from 'storybook/test'
  import { onDestroy } from 'svelte'
  import { DEDICATED_IDENTITY } from '#entities/agent/index.js'
  import { Composer } from '#features/compose-message/index.js'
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
  import type { AgentEvent, DeferredCallView, HistoryPage } from '@kodama/agents/protocol'

  let registry = $state(registryRows.map((row) => ({ ...row, avatar: { ...row.avatar } })))
  const live = createLiveWorkspace(() => registry)
  onDestroy(() => live.dispose())

  let currentAgentId: string = $state(mainAgentId)
  let draft = $state('')
  let provider = $state('anthropic')
  let model = $state('claude-sonnet-5-5')
  let agentTools = $state(tools.map((tool) => ({ ...tool })))
  let approvals: Record<string, DeferredCallView[]> = $state({})

  let nextEntry = 100
  let nextSubmission = 10

  function emit(agentId: string, item: AgentEvent): void {
    live.dispatch(agentId, item)
  }

  let workspace = $state<ReturnType<typeof Workspace>>()
  let earlierPages: (() => HistoryPage | Promise<HistoryPage>)[] = []

  async function loadEarlier(): Promise<void> {
    const agentId = currentAgentId
    const before = live.live(agentId).earlier
    const page = await earlierPages.shift()?.()
    if (before === undefined || !page) throw new Error('No earlier page')
    await wait(1)
    workspace?.insertAbove(() => live.prepend(agentId, before, page))
  }

  const wait = (ms: number) =>
    new Promise((resolve) =>
      setTimeout(resolve, matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : ms),
    )

  async function write(agentId: string, text: string): Promise<void> {
    emit(agentId, event.messageStart())
    for (const char of Array.from(text)) {
      emit(agentId, event.text(char))
      await wait(20)
    }
    emit(agentId, event.messageEnd(assistantEntry(nextEntry++, [block.text(text)])))
  }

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
            'ここまでの材料でざっくり**骨組み**を作りました。\n\n- **1オブジェクト1アラーム**：`setAlarm()` で次の時刻を上書きする\n- **少なくとも1回**：失敗すると指数バックオフで再実行される\n\n明日の朝 9 時に、[公式の変更履歴](https://developers.cloudflare.com/durable-objects/api/alarms/)と突き合わせた版を出します。',
          ),
        ]),
      ]),
    )
    live.dispatch(ids.kodama, event.runStart(1))
    live.dispatch(ids.kodama, event.messageStart())
    live.dispatch(ids.kodama, event.thinking('公式の変更履歴と突き合わせ中'))
    live.labelOnAck(ids.kodama, '出典のURLも添えて')(3)
    live.labelOnAck(ids.kodama, '最後に3行で要約して')(4)
    live.dispatch(ids.kodama, event.inbox(3, 4))
  }
  seed()

  function ensureRun(): number {
    const submission = nextSubmission++
    if (!live.live(ids.kodama).running) emit(ids.kodama, event.runStart(submission))
    return submission
  }

  const actions = {
    async typing() {
      ensureRun()
      currentAgentId = ids.kodama
      for (const char of Array.from('アラームの再試行についても書いて')) {
        draft += char
        await wait(70)
      }
      await wait(600)
      const submission = nextSubmission++
      live.labelOnAck(ids.kodama, draft)(submission)
      draft = ''
      emit(
        ids.kodama,
        event.inbox(...live.queue(ids.kodama).map((item) => item.submissionId), submission),
      )
    },
    async tool() {
      ensureRun()
      const callId = `t${nextEntry}`
      const args = { query: 'Durable Objects alarm retry', limit: 5 }
      emit(
        ids.kodama,
        event.messageEnd(assistantEntry(nextEntry++, [block.toolCall(callId, 'web_search', args)])),
      )
      emit(ids.kodama, event.toolStart(callId, 'web_search', args))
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
      )
    },
    async reply() {
      const submission = ensureRun()
      await write(
        ids.kodama,
        [
          '### 再試行の扱い',
          '',
          'アラームは**1オブジェクトに1つ**。失敗すると再実行されるから、Kodama は中断した run の復旧にも使っている。',
          '',
          '```ts',
          'async alarm() {',
          '  // Resume the run the last alarm left off.',
          "  await this.resume('interrupted')",
          '  await this.ctx.storage.setAlarm(Date.now() + 60_000)',
          '}',
          '```',
          '',
          '| 項目 | 値 |',
          '| --- | --- |',
          '| 再試行 | 最大 6 回 |',
          '| 初回の待ち | 2 秒 |',
        ].join('\n'),
      )
      emit(ids.kodama, event.done(submission, 1, nextEntry - 1))
      emit(ids.kodama, event.runEnd(submission))
      emit(ids.kodama, event.inbox())
    },
    async unanswered() {
      const submission = ensureRun()
      await wait(600)
      emit(ids.kodama, event.unanswered(submission, 'overflow'))
      emit(ids.kodama, event.runEnd(submission))
    },
    async cancel(agentId: string = ids.kodama) {
      const submission = agentId === ids.kodama ? ensureRun() : nextSubmission++
      await wait(800)
      emit(agentId, event.unanswered(submission, 'aborted', 1))
      emit(agentId, event.runEnd(submission))
      emit(agentId, event.inbox())
    },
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
      emit(ids.kodama, event.toolStart(callId, 'contact_agent', args))
      await wait(900)
      const request = nextSubmission++
      emit(ids.research, event.runStart(request))
      emit(ids.research, event.entry(peerEntry(nextEntry++, ids.kodama, 1, args.message)))
      await write(ids.research, '再試行と指数バックオフの論文を2件見つけました。')
      emit(ids.research, event.done(request, 1, nextEntry - 1))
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
      )
    },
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
      emit(ids.kodama, event.toolStart(callId, 'execute_code', args))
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
      )
      approvals = {
        ...approvals,
        [ids.kodama]: [
          { ...pendingApproval, createdAt: Date.now(), expiresAt: Date.now() + 86_400_000 },
        ],
      }
    },
    async alarm() {
      const submission = nextSubmission++
      emit(ids.scheduler, event.runStart(submission))
      emit(ids.scheduler, event.entry(scheduledEntry(nextEntry++, 'task-morning', Date.now())))
      await wait(1200)
      await write(ids.scheduler, '朝のまとめを送りました。')
      emit(ids.scheduler, event.done(submission, 1, nextEntry - 1))
      emit(ids.scheduler, event.runEnd(submission))
    },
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
    },
  }

  function play(): () => void {
    let stopped = false
    void (async () => {
      await wait(800)
      for (const name of [
        'typing',
        'tool',
        'contact',
        'reply',
        'approval',
        'alarm',
        'pause',
        'cancel',
        'unanswered',
        'pause',
      ] as const) {
        if (stopped) return
        await actions[name]()
        await wait(900)
      }
    })()
    return () => {
      stopped = true
    }
  }

  const agentsNow = $derived(live.agents)
  const current = $derived(agentsNow.find((agent) => agent.agentId === currentAgentId))
  const running = $derived(live.live(currentAgentId).running)
  const profile = $derived({
    agent: current
      ? profileOf(current)
      : {
          displayName: '',
          status: 'live' as const,
          avatar: { ...DEDICATED_IDENTITY, pose: 'idle' as const },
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
    unavailable={current?.status === 'paused' ? '一時停止中のため送信できません' : undefined}
    onsend={(text) => {
      emit(currentAgentId, event.entry(userEntry(nextEntry++, text)))
    }}
    onqueue={(text) => {
      const submission = nextSubmission++
      live.labelOnAck(currentAgentId, text)(submission)
      emit(
        currentAgentId,
        event.inbox(...live.queue(currentAgentId).map((item) => item.submissionId), submission),
      )
    }}
    oncancel={() => actions.cancel(currentAgentId)}
  />
{/snippet}

{#snippet screen(args: { pane?: 'list' | 'conversation'; detailsOpen?: boolean; class?: string })}
  <Workspace
    bind:this={workspace}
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
      approvals={approvals[currentAgentId] ?? []}
      onretry={({ text }) => {
        emit(currentAgentId, event.entry(userEntry(nextEntry++, text)))
      }}
      onearlier={loadEarlier}
      onresolve={({ approvalId, decision }) => {
        approvals = {
          ...approvals,
          [currentAgentId]: (approvals[currentAgentId] ?? []).map((call) =>
            call.approvalId === approvalId
              ? { ...call, state: decision === 'approve' ? 'approved' : 'denied' }
              : call,
          ),
        }
      }}
    />
  </Workspace>
{/snippet}

<Story name="Default" asChild>
  {@render screen({})}
</Story>

<Story
  name="Follow the latest turn"
  asChild
  globals={{ viewport: { value: 'desktop', isRotated: false } }}
  play={async ({ canvas }) => {
    const scroll = () => canvas.getByRole('region', { name: '会話履歴' })
    const atBottom = () => scroll().scrollHeight - scroll().clientHeight - scroll().scrollTop <= 1
    const history = (agentId: string) =>
      emit(
        agentId,
        event.snapshot(
          Array.from({ length: 40 }, (_, i) => userEntry(i + 1, `${agentId} message ${i + 1}`)),
        ),
      )
    const append = (id: number) => emit(ids.kodama, event.entry(userEntry(id, `New message ${id}`)))
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

    // The snapshot arrives after the scroller mounts, as on a newly attached subscription.
    await canvas.findByRole('main', { name: 'Kodama との会話' })
    history(ids.kodama)
    await canvas.findByText(`${ids.kodama} message 40`)
    await waitFor(() => expect(scroll().scrollTop).toBeGreaterThan(0))
    await waitFor(() => expect(atBottom()).toBe(true))
    append(41)
    await canvas.findByText('New message 41')
    await waitFor(() => expect(atBottom()).toBe(true))

    // Scroll anchoring moves the position down when earlier messages above it grow.
    await frame()
    const content = scroll().firstElementChild
    if (!(content instanceof HTMLElement)) throw new Error('The scroller has no content')
    content.style.paddingBlock = '300px 100px'
    scroll().scrollTop += 300
    await frame()
    await frame()
    await expect(atBottom()).toBe(true)
    await expect(canvas.queryByRole('button', { name: '最新へ' })).toBeNull()
    content.style.paddingBlock = ''
    await waitFor(() => expect(atBottom()).toBe(true))

    scroll().scrollTop = 50
    await frame()
    append(42)
    await canvas.findByText('New message 42')
    await frame()
    await frame()
    await expect(scroll().scrollTop).toBe(50)

    scroll().scrollTop = scroll().scrollHeight
    await frame()
    append(43)
    await canvas.findByText('New message 43')
    await waitFor(() => expect(atBottom()).toBe(true))

    scroll().scrollTop = 50
    await frame()
    await userEvent.click(canvas.getByRole('button', { name: /^research/ }))
    await canvas.findByRole('main', { name: 'research との会話' })
    const loading = canvas.getByText('会話を読み込んでいます')
    await expect(loading.checkVisibility({ visibilityProperty: true })).toBe(true)
    history(ids.research)
    await canvas.findByText(`${ids.research} message 40`)
    await waitFor(() => expect(scroll().scrollTop).toBeGreaterThan(0))
    await waitFor(() => expect(atBottom()).toBe(true))
    await userEvent.click(canvas.getByRole('button', { name: /^メイン Kodama/ }))
    await canvas.findByText('New message 43')
    await waitFor(() => expect(atBottom()).toBe(true))
  }}
>
  {@render screen({})}
</Story>

<Story
  name="Load earlier messages"
  tags={['!dev', '!autodocs']}
  asChild
  globals={{ viewport: { value: 'desktop', isRotated: false } }}
  play={async ({ canvas }) => {
    const scroll = () => canvas.getByRole('region', { name: '会話履歴' })
    const atBottom = () => scroll().scrollHeight - scroll().clientHeight - scroll().scrollTop <= 1
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    const entries = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, index) => {
        const id = from + index
        return id % 2
          ? userEntry(id, `Question ${id}`)
          : assistantEntry(id, [block.text(`**Reply ${id}**\n\n${'A longer answer. '.repeat(40)}`)])
      })

    await canvas.findByRole('main', { name: 'Kodama との会話' })
    const failure = () => {
      throw new Error('offline')
    }
    const retried = Promise.withResolvers<void>()
    const duplicate = fn(failure)
    earlierPages = [
      () => ({ entries: entries(41, 81), earlier: true }),
      failure,
      async () => {
        await retried.promise
        return { entries: entries(1, 41) }
      },
      duplicate,
    ]
    emit(ids.kodama, event.snapshot(entries(81, 121), { earlier: true }))
    await canvas.findByText('Question 119')
    await waitFor(() => expect(scroll().scrollTop).toBeGreaterThan(0))
    await waitFor(() => expect(atBottom()).toBe(true))
    await expect(canvas.queryByText('Question 79')).toBeNull()

    const announce = spyOn(document, 'ariaNotify')
    // A reader's scroll reaches the page before its next layout, unlike one made in a frame callback.
    const toTop = async () => {
      await wait(1)
      scroll().scrollTop = 0
    }
    await toTop()
    const reading = await canvas.findByText('Question 81')
    const top = reading.getBoundingClientRect().top
    await canvas.findByText('Question 41')
    for (let i = 0; i < 5; i++) await frame()
    await expect(Math.abs(reading.getBoundingClientRect().top - top)).toBeLessThanOrEqual(1)

    await toTop()
    await userEvent.click(
      await canvas.findByRole('button', { name: /以前のメッセージを再読み込み/ }),
    )
    // The loading row is back in view while the retry is still waiting for its page.
    await canvas.findByText('以前のメッセージを読み込んでいます')
    for (let i = 0; i < 5; i++) await frame()
    retried.resolve()
    await canvas.findByText('Question 1')
    await expect(duplicate).not.toHaveBeenCalled()
    await expect(canvas.queryByText('以前のメッセージを読み込んでいます')).toBeNull()
    await expect(announce).not.toHaveBeenCalled()

    // A reconnect brings only the latest entries again.
    emit(ids.kodama, event.snapshot(entries(83, 123), { earlier: true }))
    await canvas.findByText('Question 121')
    await expect(canvas.getByText('Question 1')).toBeInTheDocument()
    await waitFor(() => expect(announce).toHaveBeenCalledOnce())

    // The latest entries can be nothing but results of calls on the page before.
    const opened = Promise.withResolvers<void>()
    earlierPages = [
      async () => {
        await opened.promise
        return {
          entries: [
            userEntry(200, 'Question 200'),
            assistantEntry(201, [
              block.text('Reply 201'),
              block.toolCall('late', 'read_file', { path: 'notes.md' }),
            ]),
          ],
        }
      },
    ]
    emit(
      ids.kodama,
      event.snapshot([toolResultEntry(202, 'late', 'read_file', 'notes')], { earlier: true }),
    )
    await waitFor(() => expect(canvas.queryByText('Question 121')).toBeNull())
    for (let i = 0; i < 5; i++) await frame()
    opened.resolve()
    await canvas.findByText('Reply 201')
    for (let i = 0; i < 5; i++) await frame()
    await expect(announce).toHaveBeenCalledOnce()
  }}
>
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
          'The same screen driven by events. Opened, it plays real sequences of `subscribe` events once, as if the agents were working: typing during a run and Tab (`inbox_update`), a tool call (`tool_execution_start`, `_end`), a request to research (a letter out on `contact_agent`, research’s run on `kodama.agent-message`, and the letter back when the call returns), a reply streamed as Markdown through Streamdown, its code highlighted as it arrives (`message_update`, `submission`, `run_end`), a call deferred for approval, a reservation waking scheduler (`kodama.scheduled-message`), pausing and resuming writer (its registry row), a cancel, and an unanswered input. The birds’ poses follow from the events alone.',
      },
    },
  }}
>
  <div class="contents" {@attach play}>
    {@render screen({})}
  </div>
</Story>
