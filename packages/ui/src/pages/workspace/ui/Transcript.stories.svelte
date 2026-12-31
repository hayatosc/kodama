<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent, waitFor } from 'storybook/test'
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
  import { agentRows } from '#testing/settings.js'
  import { agents, ids, pendingApproval } from '#testing/workspace.js'
  import { applyEvent, emptyLive, replayed } from '../model/transcript.js'
  import Transcript from './Transcript.svelte'

  const live = [
    event.snapshot([
      peerEntry(1, ids.kodama, 1, 'Durable Objects のアラームの論文を探して'),
      assistantEntry(2, [
        block.thinking('論文データベースを当たる'),
        block.toolCall('t1', 'web_search', { query: 'durable objects alarm retry', limit: 5 }),
      ]),
      toolResultEntry(
        3,
        't1',
        'web_search',
        JSON.stringify({
          type: 'untrusted_external_data',
          version: 1,
          data: {
            answer: 'アラームは失敗すると指数バックオフで再試行されます。',
            sources: [
              {
                title: 'Alarms · Cloudflare docs',
                url: 'https://developers.cloudflare.com/alarms/',
              },
            ],
          },
        }),
        { durationMs: 2600 },
      ),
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
        JSON.stringify({
          seq: 1,
          deliveryState: 'dispatched',
          deliverAfter: 5000,
          files: [
            { artifactId: '0198c0de-0000-7000-8000-000000000001', filename: '明日の予定.csv' },
          ],
        }),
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

  const loadMore = fn()
  const beforeSummary = replayed([
    userEntry(1, '旅行の計画を立てたい'),
    assistantEntry(2, [block.text('どこへ行きますか？')]),
  ])
  const afterSummary = applyEvent(
    emptyLive(),
    event.snapshot([
      userEntry(3, '宿も探して'),
      assistantEntry(4, [block.text('3件見つけました。')]),
    ]),
    0,
  )

  const summaryFailed = [
    event.snapshot([userEntry(1, 'さっきの資料の続きをお願い')]),
    event.runStart(2),
    event.unanswered(2, 'model_error', 1, 'Compaction failed: Summarization failed: 429 slow down'),
    event.runEnd(2),
  ].reduce((live, item) => applyEvent(live, item, 0), emptyLive())

  const failed = applyEvent(attempt, event.unanswered(1, 'model_error', 1), 1)

  const chooseModel = fn()
  const missingModel = applyEvent(
    applyEvent(
      emptyLive(),
      event.snapshot([
        userEntry(1, 'こんにちは'),
        failedEntry(2, 'OpenAI API error (404): {"code":"model_not_found"}'),
      ]),
      0,
    ),
    event.unanswered(1, 'model_error', 1),
    1,
  )

  const retrying = [
    event.snapshot([userEntry(1, 'こんにちは')]),
    event.runStart(2),
    event.messageEnd(failedEntry(2, '529 {"error":{"type":"overloaded_error"}}')),
    event.messageEnd(failedEntry(3, '529 {"error":{"type":"overloaded_error"}}')),
    { type: 'auto_retry_start' as const, attempt: 2, at: 0, errorMessage: 'overloaded' },
  ].reduce((live, next) => applyEvent(live, next, 0), emptyLive())

  const compacting = [
    event.snapshot([userEntry(1, 'さっきの資料の続きをお願い')]),
    event.runStart(2),
    event.compactionStart(7, true),
  ].reduce((live, next) => applyEvent(live, next, 0), emptyLive())

  const asked = (seq: number, text: string, requestId: string) => ({
    ...userEntry(seq, text),
    kind: 'kodama.operator-message',
    data: { requestId },
  })
  const answered = applyEvent(
    emptyLive(),
    event.snapshot([
      asked(1, '企画の部屋に頼んで', 'first'),
      assistantEntry(2, [block.text('投稿する内容を用意しました。')]),
      asked(3, '批評の部屋にも頼んで', 'second'),
      assistantEntry(4, [block.text('こちらも用意しました。')]),
    ]),
    0,
  )
  const answering = applyEvent(answered, event.runStart(5), 0)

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

  const start = fn()
  const open = fn()
  const additions = ['one', 'two'].map((approvalId) => ({
    ...proposal,
    approvalId,
    prompt: { ...proposal.prompt, choices: proposal.prompt.choices.slice(0, 1) },
  }))
  const several = ['one', 'two', 'three'].map((approvalId) => ({ ...pendingApproval, approvalId }))
  const newAgents = ['editor', 'translator'].map((approvalId) => ({
    ...pendingApproval,
    approvalId,
    toolName: 'create_agent',
    argumentsJson: JSON.stringify({ displayName: approvalId, systemPrompt: '文章を整えます。' }),
    reason: `「${approvalId}」を作成します。`,
  }))
  const creation = applyEvent(
    emptyLive(),
    event.snapshot([
      assistantEntry(1, [block.toolCall('made', 'create_agent', { displayName: 'research' })]),
      toolResultEntry(
        2,
        'made',
        'create_agent',
        JSON.stringify({ agentId: ids.research, displayName: 'research', status: 'active' }),
      ),
    ]),
    0,
  )

  const noteFile = '0197a2a0-0000-7000-8000-0000000000f2'
  const undo = fn(async () => {})
  const reserve = fn(async () => {})
  const unreserved = applyEvent(
    emptyLive(),
    event.snapshot([
      userEntry(1, '朝のニュースまとめ、もういらない'),
      assistantEntry(2, [
        block.toolCall('stop', 'cancel_scheduled_task', { task_id: 'task-morning' }),
      ]),
      toolResultEntry(
        3,
        'stop',
        'cancel_scheduled_task',
        JSON.stringify({
          status: 'cancelled',
          tooLateForCurrent: false,
          cancelled: {
            title: '朝のニュースをまとめて送る',
            rule: { kind: 'cron', start: 1, expression: '0 8 * * *', timezone: 'Asia/Tokyo' },
            state: 'active',
          },
        }),
      ),
      assistantEntry(4, [block.text('毎朝8時のニュースまとめを取り消しました。')]),
    ]),
    0,
  )
  const restore = fn(async () => {})
  const discarded = applyEvent(
    emptyLive(),
    event.snapshot([
      userEntry(1, '買い物リストをテキストファイルで作って'),
      assistantEntry(2, [
        block.toolCall('make', 'create_artifact', { filename: '買い物リスト.txt' }),
      ]),
      toolResultEntry(
        3,
        'make',
        'create_artifact',
        JSON.stringify({ artifactId: noteFile, filename: '買い物リスト.txt', size: 42 }),
      ),
      assistantEntry(4, [block.text('買い物リストを作成しました。')]),
      userEntry(5, 'やっぱりさっきのファイルいらないから消して'),
      assistantEntry(6, [block.toolCall('drop', 'delete_artifact', { artifactId: noteFile })]),
      toolResultEntry(
        7,
        'drop',
        'delete_artifact',
        JSON.stringify({ deleted: true, filename: '買い物リスト.txt' }),
      ),
      assistantEntry(8, [block.text('「買い物リスト.txt」を削除しました。')]),
    ]),
    0,
  )
  const changed = applyEvent(
    emptyLive(),
    event.snapshot([
      userEntry(1, 'writerの指示に「結論を最初の1行に書く」を足して'),
      assistantEntry(2, [
        block.toolCall('edit', 'update_agent_config', { target: 'writer', reason: '依頼のため' }),
      ]),
      toolResultEntry(
        3,
        'edit',
        'update_agent_config',
        JSON.stringify({
          agentId: ids.writer,
          displayName: 'writer',
          version: 3,
          apply: { state: 'applied', appliedVersion: 3 },
          changes: '指示文\n追加：結論を最初の1行に書く',
          undo: { version: 2 },
        }),
      ),
      assistantEntry(4, [block.text('writerの指示に追記しました。')]),
    ]),
    0,
  )

  const reportFile = '0197a2a0-0000-7000-8000-0000000000f1'
  const filed = applyEvent(
    emptyLive(),
    event.snapshot([
      userEntry(1, 'この一覧を月ごとに集計して', undefined, [
        { artifactId: noteFile, filename: '売上一覧.csv', size: 2048 },
      ]),
      assistantEntry(2, [
        block.toolCall('sum', 'execute_code', { code: 'export default run', files: [] }),
      ]),
      toolResultEntry(
        3,
        'sum',
        'execute_code',
        JSON.stringify({
          result: { rows: 12 },
          files: [{ artifactId: reportFile, filename: '月別集計_2026年度_全店舗_確定版.csv' }],
        }),
      ),
      assistantEntry(4, [block.text('月ごとに集計しました。')]),
    ]),
    0,
  )

  const { Story } = defineMeta({
    title: 'Screens/Transcript',
    component: Transcript,
    tags: ['autodocs'],
    args: { live, agents },
    parameters: {
      layout: 'padded',
      docs: {
        description: {
          component:
            'One agent’s conversation drawn from its `subscribe` events: the operator’s messages (`kodama.operator-message`), other agents’ requests with their sender (`kodama.agent-message`), the runs a reservation started (`kodama.scheduled-message`), thoughts, tool calls from `tool_execution_start` to their result, and replies, or the provider’s error when a reply failed; then calls waiting for approval (`deferredCalls`) and the reply being written. Replies and peer requests are Markdown, rendered by Streamdown as they stream.',
        },
      },
    },
  })
</script>

<script lang="ts">
  import { tick } from 'svelte'

  const TURNS = 80
  const longHistory = () =>
    applyEvent(
      emptyLive(),
      event.snapshot(
        Array.from({ length: TURNS }, (_, index) => [
          userEntry(index * 2 + 1, `質問 ${index + 1}`),
          assistantEntry(index * 2 + 2, [block.text(`回答です。\n\n- 項目 ${index + 1}`)]),
        ]).flat(),
      ),
      Date.now(),
    )
  let longLive = $state.raw(emptyLive())
  let longAgent = $state<string>(ids.kodama)
  let transcript = $state<Transcript>()
</script>

<Story name="Default" />

<Story
  name="Scheduled report without a final reply"
  args={{ live: report, agentId: '0198c0de-0000-7000-8000-0000000000aa' }}
  play={async ({ canvas }) => {
    await expect(canvas.getByText(/予約で起動/)).toHaveAttribute('data-entry-key', 'e1')
    const report = canvas.getByText(/予約の確認が終わりました。/)
    await expect(report).toBeVisible()
    await expect(report.closest('[data-slot="message"]')).toHaveAttribute('data-entry-key', 'e2.0')
    await expect(canvas.getByText(/明日の予定が2件あります。/)).toBeVisible()
    await expect(canvas.getByRole('link', { name: /明日の予定\.csv/ })).toBeVisible()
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
  name="Single instructions"
  args={{
    live: applyEvent(emptyLive(), event.snapshot([]), 0),
    approvals: additions,
    onresolve: choose,
  }}
  play={async ({ canvas }) => {
    choose.mockClear()
    await expect(canvas.queryByRole('checkbox')).not.toBeInTheDocument()
    const [add] = canvas.getAllByRole('button', { name: '追加する' })
    if (!add) throw new Error('Missing the add button')
    await userEvent.click(add)
    await expect(choose).toHaveBeenCalledExactlyOnceWith({
      approvalId: 'one',
      decision: 'approve',
      selected: [0],
    })
    choose.mockClear()
    await userEvent.click(canvas.getByRole('button', { name: 'すべて承認' }))
    await waitFor(() => expect(choose).toHaveBeenCalledTimes(2))
    await expect(choose).toHaveBeenLastCalledWith({
      approvalId: 'two',
      decision: 'approve',
      selected: [0],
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
  name="Several new agents"
  args={{ approvals: newAgents, onresolve: choose }}
  play={async ({ canvas }) => {
    choose.mockClear()
    const [web] = canvas.getAllByRole('radio', { name: /ウェブのみ/ })
    if (!web) throw new Error('Missing the permission')
    await userEvent.click(web)
    await userEvent.click(canvas.getByRole('button', { name: 'すべて承認' }))
    await waitFor(() => expect(choose).toHaveBeenCalledTimes(2))
    await expect(choose.mock.calls).toMatchObject([
      [{ approvalId: 'editor', decision: 'approve', agentPermissions: 'web' }],
      [{ approvalId: 'translator', decision: 'approve', agentPermissions: 'standard' }],
    ])
  }}
/>

<Story
  name="Several approvals"
  args={{ approvals: [...several, proposal], onresolve: choose }}
  play={async ({ canvas }) => {
    choose.mockClear()
    await expect(canvas.getByText('承認待ちが3件あります')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'すべて承認' }))
    await waitFor(() =>
      expect(choose.mock.calls).toEqual(
        several.map(({ approvalId }) => [{ approvalId, decision: 'approve' }]),
      ),
    )
  }}
/>

<Story
  name="Fresh conversation"
  args={{
    live: {
      ...emptyLive(),
      loaded: true,
      items: [
        {
          kind: 'assistant',
          key: 'greeting',
          entryId: 1,
          plain: true,
          text: 'Kodamaです。\nまずは何から始めましょうか？',
        },
      ],
    },
    starters: ['できることを教えて', '最近の気になるニュースを調べて、要点を3つにまとめて'],
    onstart: start,
  }}
  play={async ({ canvas }) => {
    start.mockClear()
    await userEvent.click(canvas.getByRole('button', { name: 'できることを教えて' }))
    await expect(start).toHaveBeenCalledExactlyOnceWith('できることを教えて')
  }}
/>

<Story
  name="Files can be downloaded"
  args={{ live: filed, agentId: ids.kodama }}
  play={async ({ canvas }) => {
    const made = canvas.getByRole('link', { name: /月別集計.*をダウンロード/ })
    await expect(made).toHaveAttribute('href', `/api/agents/${ids.kodama}/files/${reportFile}`)
    await expect(made).toHaveAttribute('download', '月別集計_2026年度_全店舗_確定版.csv')
    await expect(canvas.getByRole('link', { name: /売上一覧/ })).toHaveAttribute(
      'href',
      `/api/agents/${ids.kodama}/files/${noteFile}`,
    )
  }}
/>
<Story
  name="Created agent can be opened"
  args={{ live: creation, onopenagent: open }}
  play={async ({ canvas }) => {
    open.mockClear()
    await userEvent.click(canvas.getByRole('button', { name: /research.*と話す/ }))
    await expect(open).toHaveBeenCalledExactlyOnceWith(ids.research)
  }}
/>

<Story
  name="Deleted file can be put back"
  args={{
    live: discarded,
    agentId: ids.kodama,
    files: { [noteFile]: 'deleted' },
    onrestore: restore,
  }}
  play={async ({ canvas }) => {
    restore.mockClear()
    await expect(canvas.queryByRole('link', { name: /買い物リスト/ })).toBeNull()
    await userEvent.click(
      canvas.getByRole('button', { name: '「買い物リスト.txt」のファイルを元に戻す' }),
    )
    await expect(restore).toHaveBeenCalledExactlyOnceWith({
      artifactId: noteFile,
      filename: '買い物リスト.txt',
    })
  }}
/>

<Story
  name="Deleted file was put back"
  args={{
    live: discarded,
    agentId: ids.kodama,
    files: { [noteFile]: 'available' },
    onrestore: restore,
  }}
  play={async ({ canvas }) => {
    await expect(canvas.getByRole('link', { name: /買い物リスト/ })).toBeVisible()
    await expect(canvas.queryByRole('button', { name: /元に戻す/ })).toBeNull()
  }}
/>

<Story
  name="Cancelled reservation can be put back"
  args={{ live: unreserved, agentId: ids.kodama, reservations: [], onreserve: reserve }}
  play={async ({ canvas }) => {
    reserve.mockClear()
    await userEvent.click(
      canvas.getByRole('button', { name: '「朝のニュースをまとめて送る」の予約を元に戻す' }),
    )
    await expect(reserve).toHaveBeenCalledExactlyOnceWith({
      taskId: 'task-morning',
      title: '朝のニュースをまとめて送る',
      undo: 'resume',
    })
  }}
/>

<Story
  name="Changed agent can be put back"
  args={{ live: changed, summaries: agentRows, onundo: undo }}
  play={async ({ canvas }) => {
    undo.mockClear()
    await expect(canvas.getByText(/追加：結論を最初の1行に書く/)).toBeInTheDocument()
    await userEvent.click(canvas.getByRole('button', { name: '「writer」の変更を元に戻す' }))
    await expect(undo).toHaveBeenCalledExactlyOnceWith({
      agentId: ids.writer,
      version: 3,
      undo: { version: 2 },
    })
  }}
/>

<Story
  name="Automatic retry in progress"
  args={{ live: retrying }}
  play={async ({ canvas }) => {
    await expect(canvas.getAllByText('自動でやり直しています')).toHaveLength(1)
    await expect(canvas.getByText('プロバイダーが応答できませんでした。')).toBeVisible()
    await expect(canvas.queryByText(/モデルの呼び出しでエラー/)).toBeNull()
  }}
/>

<Story
  name="Summarizing a long conversation"
  args={{ live: compacting }}
  play={async ({ canvas }) => {
    await expect(canvas.getByRole('status')).toHaveTextContent('これまでの会話を整理しています')
    await expect(canvas.queryByText('考えています')).toBeNull()
  }}
/>

<Story
  name="Long pasted message"
  args={{
    live: applyEvent(
      emptyLive(),
      event.snapshot([
        userEntry(
          1,
          Array.from({ length: 200 }, (_, row) => `${row + 1}行目の記録です。`).join('\n'),
        ),
        assistantEntry(2, [block.text('受け取りました。')]),
      ]),
      0,
    ),
  }}
  play={async ({ canvas }) => {
    const bubble = canvas.getByText(/200行目の記録です。/)
    const expand = await canvas.findByRole('button', { name: '全文を表示' })
    expect(bubble.offsetHeight).toBeLessThan(400)
    await userEvent.click(expand)
    expect(bubble.offsetHeight).toBeGreaterThan(2000)
    await userEvent.click(canvas.getByRole('button', { name: '本文を折りたたむ' }))
    expect(bubble.offsetHeight).toBeLessThan(400)
  }}
/>

<Story
  name="Before a summary"
  beforeEach={() => {
    loadMore.mockClear()
  }}
  args={{
    live: afterSummary,
    earlier: { live: beforeSummary, loading: false, onretry: fn(), onmore: loadMore },
  }}
  play={async ({ canvas }) => {
    await expect(canvas.getByText('旅行の計画を立てたい')).toBeVisible()
    await expect(canvas.getByText('宿も探して')).toBeVisible()
    await expect(canvas.getByText('以前の会話を読み込んでいます')).toBeVisible()
    await waitFor(() => expect(loadMore).toHaveBeenCalledOnce())
  }}
/>

<Story
  name="Earlier messages failed to load"
  args={{
    live: afterSummary,
    earlier: {
      live: emptyLive(),
      loading: false,
      error: new Error('Failed to fetch'),
      onretry: loadMore,
    },
  }}
  play={async ({ canvas }) => {
    loadMore.mockClear()
    await expect(canvas.getByRole('alert')).toHaveTextContent('以前の会話を読み込めませんでした')
    await userEvent.click(canvas.getByRole('button', { name: '再読み込み' }))
    expect(loadMore).toHaveBeenCalledOnce()
  }}
/>

<Story
  name="Failed reply"
  args={{ live: failed, onretry: retry }}
  play={async ({ canvas }) => {
    retry.mockClear()
    await expect(canvas.queryByText('応答を停止しました')).toBeNull()
    await expect(canvas.getByRole('link', { name: '認証情報を開く' })).toHaveAttribute(
      'href',
      expect.stringMatching(/#settings\/credentials$/),
    )
    await userEvent.click(canvas.getByRole('button', { name: '再試行' }))
    expect(retry).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'こんにちは。自己紹介して' }),
    )
  }}
  parameters={{
    docs: {
      description: {
        story:
          'A reply the model failed to give: 応答できませんでした with the provider’s error, confirmed by the terminal submission receipt. If the event stream has no final receipt, the transcript shows the provider attempt without asserting a final outcome.',
      },
    },
  }}
/>

<Story
  name="Reply that needs another model"
  args={{ live: missingModel, onretry: retry, onchoosemodel: chooseModel }}
  play={async ({ canvas }) => {
    chooseModel.mockClear()
    await expect(canvas.queryByRole('link', { name: '認証情報を開く' })).toBeNull()
    await userEvent.click(canvas.getByRole('button', { name: 'モデルを変更' }))
    await expect(chooseModel).toHaveBeenCalledOnce()
  }}
/>

<Story
  name="Run failed before any reply"
  args={{ live: summaryFailed, onretry: retry }}
  play={async ({ canvas }) => {
    await expect(canvas.getByText('応答できませんでした')).toBeVisible()
    await expect(canvas.getByText(/^プロバイダーの利用上限に達しました/)).toBeVisible()
    await expect(canvas.getByRole('button', { name: '再試行' })).toBeVisible()
  }}
/>

{#snippet card(requestId: string)}
  <p>提案 {requestId}</p>
{/snippet}

<Story
  name="Proposals follow the reply"
  args={{ live: answered, handoffs: card }}
  play={async ({ canvasElement }) => {
    await expect(canvasElement).toHaveTextContent(
      /企画の部屋に頼んで.*投稿する内容を用意しました。.*提案 first.*批評の部屋にも頼んで.*こちらも用意しました。.*提案 second/,
    )
  }}
/>

<Story
  name="Proposal waits for the reply to end"
  args={{ live: answering, handoffs: card }}
  play={async ({ canvas }) => {
    await expect(canvas.getByText('提案 first')).toBeVisible()
    await expect(canvas.queryByText('提案 second')).toBeNull()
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
    const target = canvas.getByText('mailer 承認待ち')
    await expect(target).toBeVisible()
    await expect(target.clientWidth).toBeGreaterThan(0)
    await expect(canvas.getByText('assistant 承認待ち')).toBeVisible()
    await expect(canvas.queryByText('Kodama 承認待ち')).not.toBeInTheDocument()
  }}
/>

<Story
  name="Elapsed time includes reconnect"
  tags={['!dev', '!autodocs']}
  args={{ live: applyEvent(completed, event.snapshot([...history, nextResult]), now + 5000) }}
  play={async ({ canvas }) => {
    await userEvent.click(canvas.getByText('作業 2件'))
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
    await expect(canvas.getByRole('button', { name: '返信をコピー' })).toBeVisible()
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
    const [run, call] = canvas.getAllByText('実行中')
    await expect(run?.closest('details')).toHaveAttribute('data-slot', 'tool-run')
    await expect(call?.closest('details')).toHaveAttribute('data-state', 'running')
    await userEvent.click(canvas.getAllByText('ウェブページの取得')[0]!)
    await expect(canvas.getByText('32s')).toBeVisible()
  }}
/>

<Story
  name="Consecutive work folds into one row"
  args={{
    live: applyEvent(
      emptyLive(),
      event.snapshot([
        userEntry(1, '週末の東京の予定を考えて'),
        assistantEntry(2, [
          block.toolCall('s1', 'web_search', { query: '東京 天気 週末' }),
          block.toolCall('s2', 'web_search', { query: '東京 イベント 週末' }),
        ]),
        toolResultEntry(3, 's1', 'web_search', '晴れ', { durationMs: 1200 }),
        toolResultEntry(4, 's2', 'web_search', '花火', { durationMs: 1500 }),
        assistantEntry(5, [
          block.thinking('会場のページも見る'),
          block.toolCall('s3', 'web_fetch', { url: 'https://example.com/hanabi' }),
        ]),
        toolResultEntry(6, 's3', 'web_fetch', '開場は18時', { durationMs: 900 }),
        assistantEntry(7, [block.text('土曜は花火がおすすめです。')]),
      ]),
      0,
    ),
  }}
  play={async ({ canvas }) => {
    const call = canvas.getByText('東京 イベント 週末')
    await expect(call).not.toBeVisible()
    await expect(canvas.getByText('ウェブ検索 2件、ウェブページの取得 1件')).toBeVisible()
    await userEvent.click(canvas.getByText('作業 3件'))
    await expect(call).toBeVisible()
    await expect(canvas.getByText('会場のページも見る')).toBeVisible()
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

<Story
  name="Long history fills in above the reader"
  asChild
  beforeEach={() => {
    longLive = emptyLive()
  }}
  play={async ({ canvas, canvasElement }) => {
    const region = canvas.getByRole('region', { name: '会話履歴' })
    const count = () => canvasElement.querySelectorAll('[data-role="user"]').length
    const open = canvas.getByRole('button', { name: '会話を開く' })
    open.click()
    await tick()
    expect(count()).toBeLessThan(TURNS)
    await expect(canvas.getByText(`質問 ${TURNS}`)).toBeInTheDocument()
    region.scrollTop = 0
    const reading = canvasElement.querySelector('[data-role="user"]')
    if (!reading) throw new Error('No message is rendered')
    const top = reading.getBoundingClientRect().top
    longLive = applyEvent(longLive, event.entry(userEntry(TURNS * 2 + 1, '途中の質問')), Date.now())
    await tick()
    expect(reading.isConnected).toBe(true)
    await waitFor(() => expect(count()).toBe(TURNS + 1), { timeout: 10_000 })
    expect(Math.abs(reading.getBoundingClientRect().top - top)).toBeLessThan(2)
    const texts = [...canvasElement.querySelectorAll('[data-role="user"]')].map((row) =>
      row.textContent?.trim().replace(/^あなた:\s*/, ''),
    )
    expect(texts).toEqual([
      ...Array.from({ length: TURNS }, (_, index) => `質問 ${index + 1}`),
      '途中の質問',
    ])

    longLive = emptyLive()
    await tick()
  }}
>
  <button type="button" onclick={() => (longLive = longHistory())}>会話を開く</button>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users must be able to scroll a transcript containing only text.) -->
  <div role="region" aria-label="会話履歴" tabindex="0" class="h-96 w-160 overflow-y-auto">
    <Transcript live={longLive} {agents} agentId={ids.kodama} />
  </div>
</Story>

<Story
  name="Another long history starts from its latest messages"
  asChild
  beforeEach={() => {
    longLive = emptyLive()
    longAgent = ids.kodama
  }}
  play={async ({ canvas, canvasElement }) => {
    const count = () => canvasElement.querySelectorAll('[data-role="user"]').length
    const whole = longHistory()
    longLive = { ...whole, items: whole.items.slice(-40) }
    await tick()
    const opening = count()
    longLive = whole
    await tick()
    expect(count()).toBe(opening)
    canvas.getByRole('button', { name: 'すべて描画' }).click()
    expect(count()).toBe(TURNS)
    longAgent = ids.research
    longLive = longHistory()
    await tick()
    expect(count()).toBe(opening)
  }}
>
  <button type="button" onclick={() => transcript?.renderAll()}>すべて描画</button>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users must be able to scroll a transcript containing only text.) -->
  <div role="region" aria-label="会話履歴" tabindex="0" class="h-96 w-160 overflow-y-auto">
    <Transcript bind:this={transcript} live={longLive} {agents} agentId={longAgent} />
  </div>
</Story>

<Story
  name="Seeking an old message renders the whole history"
  asChild
  beforeEach={() => {
    longLive = emptyLive()
  }}
  play={async ({ canvas }) => {
    canvas.getByRole('button', { name: '会話を開く' }).click()
    await tick()
    expect(canvas.queryByText('質問 1', { exact: true })).toBeNull()
    canvas.getByRole('button', { name: 'すべて描画' }).click()
    expect(canvas.getByText('質問 1', { exact: true })).toBeInTheDocument()
  }}
>
  <button type="button" onclick={() => (longLive = longHistory())}>会話を開く</button>
  <button type="button" onclick={() => transcript?.renderAll()}>すべて描画</button>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users must be able to scroll a transcript containing only text.) -->
  <div role="region" aria-label="会話履歴" tabindex="0" class="h-96 w-160 overflow-y-auto">
    <Transcript bind:this={transcript} live={longLive} {agents} agentId={ids.kodama} />
  </div>
</Story>
