<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent } from 'storybook/test'
  import {
    assistantEntry,
    assistantMessage,
    block,
    event,
    failedEntry,
    peerEntry,
    scheduledEntry,
    toolResultEntry,
    userEntry,
  } from '#testing/events.js'
  import { agents, ids, pendingApproval } from '#testing/workspace.js'
  import { applyEvent, emptyLive } from '../model/transcript.js'
  import Transcript from './Transcript.svelte'

  const live = [
    event.snapshot([
      peerEntry(1, ids.kodama, 1, 'Durable Objects のアラームの論文を探して'),
      assistantEntry(2, [
        block.thinking('論文データベースを当たる'),
        block.toolCall('t1', 'web_search', { query: 'durable objects alarm retry', limit: 5 }),
      ]),
      toolResultEntry(3, 't1', 'web_search', '5 件\n1. Alarms · Cloudflare docs', {
        durationMs: 2600,
      }),
      assistantEntry(4, [block.text('関連する論文を3件見つけました。\n\n要約を添えて返します。')]),
      scheduledEntry(5, 'task-morning', new Date(2026, 10, 25, 9, 0).getTime()),
      userEntry(6, '出典の URL も添えて'),
    ]),
    event.runStart(7),
    event.messageEnd(
      assistantEntry(8, [block.toolCall('t2', 'web_fetch', { url: 'https://example.org/paper' })]),
    ),
    event.toolStart('t2', 'web_fetch', { url: 'https://example.org/paper' }),
    event.messageStart(),
    event.thinking('出典のページを開いている'),
  ].reduce((state, item, index) => applyEvent(state, item, Date.now() + index), emptyLive())

  const whole = applyEvent(
    emptyLive(),
    event.snapshot([
      assistantEntry(1, [block.text('Earlier reply')]),
      assistantEntry(2, [block.text('Latest reply')]),
    ]),
    0,
  )
  const opening = { ...whole, items: whole.items.slice(-1) }
  const announced = fn()
  let handoff = $state.raw({ live: opening, settled: false })

  const report = applyEvent(
    emptyLive(),
    event.snapshot([
      scheduledEntry(1, 'morning', 5000),
      assistantEntry(2, [
        block.toolCall('report', 'send_outbox', {
          summary: '予約の確認が終わりました。',
          details: '明日の予定が2件あります。',
        }),
      ]),
      toolResultEntry(
        3,
        'report',
        'send_outbox',
        JSON.stringify({ seq: 1, deliveryState: 'dispatched', deliverAfter: 5000 }),
      ),
      assistantEntry(4, []),
    ]),
    6000,
  )

  const call = assistantEntry(2, [block.toolCall('timed', 'web_fetch', {})])
  const started = applyEvent(
    applyEvent(emptyLive(), event.messageEnd(call), 0),
    event.toolStart('timed', 'web_fetch', {}),
    1000,
  )
  const reconnected = applyEvent(
    started,
    event.snapshot([call], { running: true, tools: [['timed', 'web_fetch']] }),
    31_000,
  )
  const result = toolResultEntry(3, 'timed', 'web_fetch', 'First page')
  const finished = applyEvent(reconnected, event.entry(result), 33_000)
  const nextCall = assistantEntry(4, [block.toolCall('timed', 'web_fetch', {})])
  const history = [call, result, nextCall]
  const now = Date.now()
  const reused = applyEvent(
    finished,
    event.snapshot(history, { running: true, tools: [['timed', 'web_fetch']] }),
    now,
  )
  const nextResult = toolResultEntry(5, 'timed', 'web_fetch', 'Second page')
  const completed = applyEvent(reused, event.toolEnd('timed', 'web_fetch', nextResult), now + 4000)

  const attempt = applyEvent(
    emptyLive(),
    event.snapshot([
      userEntry(1, 'こんにちは。自己紹介して'),
      failedEntry(
        2,
        'OpenAI API error (401): {"message":"Incorrect API key provided: sk-test-****abcd. You can find your API key at https://platform.openai.com/account/api-keys.","type":"invalid_request_error","code":"invalid_api_key"}',
      ),
    ]),
    0,
  )

  const failed = applyEvent(attempt, event.unanswered(1, 'model_error'), 1)

  const handoffRewrite = {
    handoffKey: 'handoff-original',
    expectedRevision: 2,
    selectedWorkspaceId: '8c16236e-df8e-421c-b668-5ab4bfce438e',
  }
  const stopped = [
    event.snapshot([
      {
        ...userEntry(1, '依頼を書き直して'),
        kind: 'kodama.operator-message',
        data: { handoffRewrite },
      },
    ]),
    event.runStart(2),
    event.unanswered(2, 'aborted', 1),
    event.runEnd(2),
  ].reduce((state, item) => applyEvent(state, item, 0), emptyLive())
  const retry = fn()
  const choose = fn()
  const proposal = {
    ...pendingApproval,
    toolName: 'update_agent_config',
    prompt: {
      kind: 'instructions' as const,
      question:
        '昨日の会話を確認したら、こだまに同じお願いを何度かしていたよ。次から迷わないように、指示文に追加しておく？',
      choices: [
        {
          label: '頼んでいないファイルを追加しない',
          detail: '依頼にないファイルは追加せず、プッシュ前に変更一覧を確認する。',
        },
        {
          label: '判断材料をそろえる',
          detail: '判断をお願いするときは、背景と選択肢、おすすめの理由を伝える。',
        },
        {
          label: 'CIの失敗を直す',
          detail: 'CIが失敗したら原因を調べ、修正後にテストを再実行する。',
        },
      ],
    },
  }

  const { Story } = defineMeta({
    title: 'Screens/Transcript',
    component: Transcript,
    tags: ['autodocs'],
    args: { live, agents },
    parameters: {
      docs: {
        description: {
          component:
            'One agent’s conversation drawn from its `subscribe` events: the operator’s messages (`kodama.operator-message`), other agents’ requests with their sender (`kodama.agent-message`), the runs a reservation started (`kodama.scheduled-message`), thoughts, tool calls from `tool_execution_start` to their result, and replies, or the provider’s error when a reply failed; then calls waiting for approval (`deferredCalls`) and the reply being written. Replies and peer requests are Markdown, rendered by Streamdown as they stream.',
        },
      },
    },
  })
</script>

<Story name="Default" />

<Story
  name="Scheduled report without a final reply"
  args={{ live: report }}
  play={async ({ canvas }) => {
    await expect(canvas.getByText(/予約の確認が終わりました。/)).toBeVisible()
    await expect(canvas.getByText(/明日の予定が2件あります。/)).toBeVisible()
    await expect(canvas.queryByText(/send_outbox|dispatched/)).not.toBeInTheDocument()
  }}
/>

<Story
  name="Instruction choices"
  args={{
    live: applyEvent(emptyLive(), event.snapshot([]), 0),
    approvals: [proposal],
    onresolve: choose,
  }}
  play={async ({ canvas }) => {
    choose.mockClear()
    await expect(canvas.getByRole('button', { name: '0件を反映' })).toBeDisabled()
    await userEvent.click(canvas.getByRole('button', { name: 'すべて選択' }))
    await userEvent.click(canvas.getByRole('checkbox', { name: /判断材料/ }))
    await userEvent.click(canvas.getByRole('button', { name: '2件を反映' }))
    await expect(choose).toHaveBeenCalledExactlyOnceWith({
      approvalId: proposal.approvalId,
      decision: 'approve',
      selected: [0, 2],
    })
  }}
/>

<Story
  name="Waiting for approval"
  args={{ approvals: [pendingApproval] }}
  parameters={{
    docs: {
      description: { story: 'A call deferred for approval waits at the end with 承認 and 拒否.' },
    },
  }}
/>

<Story
  name="Failed reply"
  args={{ live: failed }}
  parameters={{
    docs: {
      description: {
        story:
          'A reply the model failed to give: 応答できませんでした with the provider’s error, confirmed by the terminal submission receipt. A cold snapshot shows the provider attempt without asserting a final outcome.',
      },
    },
  }}
/>

<Story
  name="Stopped response can be retried"
  args={{ live: stopped, onretry: retry }}
  play={async ({ canvas }) => {
    retry.mockClear()
    await expect(canvas.getByText('応答を停止しました')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '再試行' }))
    expect(retry).toHaveBeenCalledWith(
      expect.objectContaining({ text: '依頼を書き直して', handoffRewrite }),
    )
  }}
/>

<Story
  name="Waiting for other agents"
  args={{
    live: applyEvent(
      emptyLive(),
      event.snapshot([
        assistantEntry(1, [block.toolCall('bound', 'contact_agent', { target: 'assistant' })]),
        toolResultEntry(
          2,
          'bound',
          'contact_agent',
          JSON.stringify({ status: 'deferred', agentId: ids.mailer }),
        ),
        assistantEntry(3, [block.toolCall('legacy', 'contact_agent', { target: 'assistant' })]),
        toolResultEntry(4, 'legacy', 'contact_agent', JSON.stringify({ status: 'deferred' })),
      ]),
      0,
    ),
  }}
  play={async ({ canvas }) => {
    await expect(canvas.getByText('· mailer · 承認待ち')).toBeVisible()
    await expect(canvas.getByText('· assistant · 承認待ち')).toBeVisible()
    await expect(canvas.queryByText('· Kodama · 承認待ち')).not.toBeInTheDocument()
  }}
/>

<Story
  name="Elapsed time includes reconnect"
  tags={['!dev', '!autodocs']}
  args={{ live: applyEvent(completed, event.snapshot([...history, nextResult]), now + 5000) }}
  play={async ({ canvas }) => {
    await expect(canvas.getByText('32s')).toBeVisible()
    await expect(canvas.getByText('4.0s')).toBeVisible()
    await expect(canvas.getByText('First page').closest('details')).toContainElement(
      canvas.getByText('32s'),
    )
    await expect(canvas.getByText('Second page').closest('details')).toContainElement(
      canvas.getByText('4.0s'),
    )
  }}
/>

<Story
  name="Earlier history is not announced"
  tags={['!dev', '!autodocs']}
  asChild
  beforeEach={() => {
    handoff = { live: opening, settled: false }
    const original = document.ariaNotify
    document.ariaNotify = announced
    announced.mockClear()
    return () => {
      document.ariaNotify = original
    }
  }}
  play={async ({ canvas }) => {
    await expect(canvas.getByText('Latest reply')).toBeVisible()
    handoff = { live: whole, settled: true }
    await expect(await canvas.findByText('Earlier reply')).toBeVisible()
    await expect(announced).not.toHaveBeenCalled()
    handoff = {
      live: applyEvent(whole, event.messageEnd(assistantEntry(3, [block.text('New reply')])), 0),
      settled: true,
    }
    await expect(await canvas.findByText('New reply')).toBeVisible()
    await expect(announced).toHaveBeenCalledOnce()
  }}
>
  <Transcript {...handoff} {agents} agentId={ids.kodama} />
</Story>

<Story
  name="Tool call in progress"
  args={{ live: reused }}
  play={async ({ canvas }) => {
    await expect(canvas.getByText('First page').closest('details')).toHaveAttribute(
      'data-state',
      'done',
    )
    await expect(canvas.getByText('実行中').closest('details')).toHaveAttribute(
      'data-state',
      'running',
    )
    await expect(canvas.getByText('32s')).toBeVisible()
  }}
/>

<Story
  name="Pending call and partial reply"
  args={{
    live: [
      event.runStart(1),
      event.messageEnd(assistantEntry(2, [block.toolCall('pending', 'web_fetch', {})])),
      {
        type: 'message_start' as const,
        message: assistantMessage([
          block.text('Opening'),
          block.thinking('Thinking'),
          block.text('Ending'),
        ]),
      },
    ].reduce((state, item) => applyEvent(state, item, 0), emptyLive()),
  }}
  play={async ({ canvas }) => {
    await expect(canvas.getByText('実行待ち')).toBeVisible()
    await expect(canvas.getByText('Opening')).toBeVisible()
    await expect(canvas.getByText('Thinking')).toBeVisible()
    await expect(canvas.getByText('Ending')).toBeVisible()
  }}
/>
