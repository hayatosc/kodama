<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent } from 'storybook/test'
  import { pendingApproval } from '#testing/workspace.js'
  import ApprovalRequest from './ApprovalRequest.svelte'

  const noop = () => {}

  const createAgentCall = {
    ...pendingApproval,
    approvalId: 'approval-create',
    toolName: 'create_agent',
    argumentsJson: JSON.stringify({
      displayName: 'research',
      systemPrompt: 'You research a topic and report what the sources say, with links.',
      model: { provider: 'openai', modelId: 'gpt-6-luna' },
      avatar: { color: 'violet', accessory: 'mortarboard' },
      permissions: 'web',
      reservations: [
        {
          schedule: { kind: 'cron', expression: '0 7 * * 1-5', timezone: 'Asia/Tokyo' },
          instruction: '気になるニュースを3つにまとめて送る',
          sessionMode: 'resume',
        },
        {
          schedule: {
            kind: 'cron',
            expression: '0 17 * * 5',
            timezone: 'Asia/Tokyo',
            end_at: '2027-03-31T12:00:00+09:00',
          },
          instruction: '今週のニュースを業界ごとに振り返り、来週の見どころをまとめる。'.repeat(16),
        },
      ],
    }),
    reason: '「research」を作成します。モデルは GPT-6 Luna、提案された権限は「ウェブのみ」です。',
  }

  const githubCall = {
    ...pendingApproval,
    toolName: 'mcp_github_merge_pull_request',
    argumentsJson: JSON.stringify({ owner: 'example', repo: 'docs', pullNumber: 42 }),
  }
  const githubLabel = 'GitHub · プルリクエストをマージ'

  const { Story } = defineMeta({
    title: 'Kodama/ApprovalRequest',
    component: ApprovalRequest,
    tags: ['autodocs'],
    args: { call: { ...pendingApproval, grantTarget: pendingApproval.toolName }, onresolve: noop },
    parameters: {
      docs: {
        description: {
          component:
            'A tool call the agent deferred for approval (`deferredCalls`), shown in the conversation where it happened: the tool, the reason, the arguments, and 承認 or 拒否 until the deadline, which the caller sends to `resolveDeferredCall`. Calls wait when their policy is 確認, or when 自動 judges them risky. The turn has already finished, so the conversation goes on meanwhile. Once resolved or expired, the buttons give way to what happened.',
        },
      },
    },
  })
</script>

<script lang="ts">
  let state = $state(pendingApproval.state)

  function resolve(decision: 'approve' | 'deny') {
    state = decision === 'approve' ? 'approved' : 'denied'
  }
</script>

<Story name="Default" asChild>
  <ApprovalRequest
    call={{ ...pendingApproval, grantTarget: pendingApproval.toolName, state }}
    onresolve={resolve}
  />
</Story>

<Story
  name="Approve for the session"
  tags={['!dev', '!autodocs']}
  args={{
    call: { ...pendingApproval, grantTarget: pendingApproval.toolName },
    onresolve: fn(),
  }}
  play={async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole('radio', { name: /この会話で24時間/ }))
    await userEvent.click(canvas.getByRole('button', { name: '承認' }))
    await expect(args.onresolve).toHaveBeenCalledWith('approve', { scope: 'session' })
  }}
/>

<Story name="GitHub" asChild>
  <ApprovalRequest toolLabel={githubLabel} call={{ ...githubCall, state }} onresolve={resolve} />
</Story>

<Story
  name="Deny a GitHub request"
  tags={['!dev', '!autodocs']}
  args={{ toolLabel: githubLabel, call: githubCall, onresolve: fn() }}
  play={async ({ canvas, args }) => {
    await expect(canvas.getByText('GitHub · プルリクエストをマージ')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '拒否' }))
    await expect(args.onresolve).toHaveBeenCalledWith('deny')
  }}
/>

<Story name="Resolved" args={{ call: { ...pendingApproval, state: 'approved' } }} />

<Story
  name="Approval replaces the actions"
  tags={['!dev', '!autodocs']}
  asChild
  play={async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: '承認' }))
    await expect(canvas.getByRole('status')).toHaveTextContent('承認しました')
    await expect(canvas.queryByRole('button', { name: '承認' })).toBeNull()
  }}
>
  <ApprovalRequest call={{ ...pendingApproval, state }} onresolve={resolve} />
</Story>

<Story
  name="Create agent"
  asChild
  parameters={{
    docs: {
      description: {
        story:
          'The operator can change the proposed avatar and permissions before approving creation.',
      },
    },
  }}
>
  <ApprovalRequest call={{ ...createAgentCall, state }} onresolve={resolve} />
</Story>

<Story
  name="Approve with a different avatar and permissions"
  tags={['!dev', '!autodocs']}
  args={{ call: createAgentCall, onresolve: fn() }}
  play={async ({ canvas, args }) => {
    await expect(canvas.getByText('エージェントへの指示')).toBeVisible()
    await expect(canvas.getByText(/You research a topic/, { selector: 'p' })).toBeVisible()
    await expect(canvas.getByText(/毎週金曜 17:00/)).toBeVisible()
    const instruction = canvas.getByText(/今週のニュースを業界ごとに/, { selector: 'p' })
    const folded = instruction.parentElement
    await expect(folded?.scrollHeight).toBeGreaterThan(folded?.clientHeight ?? 0)
    await userEvent.click(await canvas.findByRole('button', { name: '全文を表示' }))
    await expect(folded?.scrollHeight).toBe(folded?.clientHeight)
    await expect(canvas.getAllByText('前回の会話を続けて実行')).toHaveLength(1)
    await expect(canvas.queryByText(/"systemPrompt"/)).toBeNull()
    await expect(canvas.getByRole('radio', { name: /ウェブのみ/ })).toBeChecked()
    await userEvent.click(canvas.getByRole('radio', { name: /標準/ }))
    await userEvent.click(canvas.getByRole('button', { name: '変更' }))
    await expect(canvas.getByRole('radio', { name: '博士帽' })).toBeChecked()
    await userEvent.click(canvas.getByRole('radio', { name: 'ひよこ' }))
    await userEvent.click(canvas.getByRole('button', { name: '承認' }))
    await expect(args.onresolve).toHaveBeenCalledWith('approve', {
      agentPermissions: 'standard',
      agentAvatar: { color: 'violet', plumage: 'chick', accessory: 'mortarboard' },
    })
  }}
/>

<Story
  name="Waiting for the decision"
  args={{ onresolve: fn(() => new Promise<void>(() => {})) }}
  play={async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole('button', { name: '承認' }))
    await expect(canvas.getByRole('button', { name: '承認中…' })).toBeDisabled()
    await expect(canvas.getByRole('button', { name: '拒否' })).toBeDisabled()
    await expect(args.onresolve).toHaveBeenCalledOnce()
  }}
/>

<Story
  name="Long and nested arguments"
  args={{
    toolLabel: 'Northwind Industries Holdings 社内ナレッジベース · ドキュメントを一括で更新',
    call: {
      ...pendingApproval,
      toolName: 'mcp_docs_update',
      grantTarget: 'mcp_docs_update',
      argumentsJson: JSON.stringify({
        url: 'https://docs.northwind-industries-holdings.example.com/spaces/engineering/pages/8f14e45fceea167a5a36dedd4bea2543',
        recipients: ['bartholomew.fitzgerald@northwind-industries-holdings.example.com', 'jo@a.co'],
        body: Array.from({ length: 24 }, (_, i) => `${i + 1}. 手順の説明`).join('\n'),
        note: '',
        dry_run: false,
      }),
    },
  }}
  play={async ({ canvas, canvasElement }) => {
    await expect(canvas.getByText('dry_run')).toBeInTheDocument()
    await expect(canvas.getByText('いいえ')).toBeVisible()
    await userEvent.click(await canvas.findByRole('button', { name: '全文を表示' }))
    await expect(canvas.getByRole('button', { name: '本文を折りたたむ' })).toBeVisible()
    const card = canvasElement.querySelector('[data-slot="approval-request"]')
    await expect(card?.scrollWidth).toBe(card?.clientWidth)
  }}
/>

<Story
  name="Calendar invitation"
  args={{
    toolLabel: 'Google カレンダー · 予定を作成',
    call: {
      ...pendingApproval,
      toolName: 'mcp_calendar_create_event',
      grantTarget: 'mcp_calendar_create_event',
      argumentsJson: JSON.stringify({
        title: '四半期の振り返り',
        start: { dateTime: '2027-01-05T10:00:00+09:00', timeZone: 'Asia/Tokyo' },
        end: { dateTime: '2027-01-05T11:00:00+09:00', timeZone: 'Asia/Tokyo' },
        attendees: [
          { email: 'jo@a.co', optional: true },
          { email: 'bartholomew.fitzgerald@northwind-industries-holdings.example.com' },
        ],
        sendUpdates: 'all',
        description: '',
      }),
    },
  }}
  play={async ({ canvas }) => {
    await expect(canvas.getByText('参加者')).toBeVisible()
    await expect(canvas.getByText(/optional: はい/)).toBeVisible()
    await expect(canvas.queryByText(/[{}]/)).toBeNull()
  }}
/>

<Story
  name="Change another agent"
  asChild
  play={async ({ canvas }) => {
    await expect(canvas.getByText(/ウェブページの取得: 確認なしで実行/)).toBeVisible()
    await expect(canvas.getByText(/「未対応のプルリクエストをまとめる」/)).toBeVisible()
    await expect(canvas.queryByText(/expectedVersion|web_fetch|0192ab34/)).toBeNull()
  }}
>
  <div class="flex flex-col gap-3">
    <ApprovalRequest
      call={{
        ...pendingApproval,
        approvalId: 'approval-config',
        toolName: 'update_agent_config',
        reason:
          'research の設定を更新（ツール構成・ツール確認ポリシー）: 調査のたびに確認が続いているため',
        argumentsJson: JSON.stringify({
          target: '0192ab34',
          expectedVersion: 4,
          reason: '調査のたびに確認が続いているため',
          tools: ['web_search', 'web_fetch', 'execute_code'],
          toolPolicy: { web_fetch: 'allow', execute_code: 'ask' },
        }),
      }}
      onresolve={noop}
    />
    <ApprovalRequest
      call={{
        ...pendingApproval,
        approvalId: 'approval-schedule',
        toolName: 'manage_agent_schedule',
        reason:
          'research の定期実行を変更: 朝に読めるようにするため（対象の予約「未対応のプルリクエストをまとめる」）',
        argumentsJson: JSON.stringify({
          target: '0192ab34',
          operation: 'edit',
          taskId: '0192ab34-task',
          reason: '朝に読めるようにするため',
          schedule: { kind: 'cron', expression: '0 8 * * 1-5', timezone: 'Asia/Tokyo' },
        }),
      }}
      onresolve={noop}
    />
  </div>
</Story>

<Story
  name="Long instruction change"
  args={{
    call: {
      ...pendingApproval,
      toolName: 'update_agent_config',
      reason: `research の設定を更新（指示文）: 手順をそろえるため\n追加：${'出典を添えて答えてください。'.repeat(28)}\n削除：${'要点だけを答えてください。'.repeat(28)}`,
      argumentsJson: JSON.stringify({
        systemPrompt: '出典を添えて答えてください。'.repeat(60),
        reason: '手順をそろえるため',
      }),
    },
    onresolve: fn(),
  }}
  play={async ({ canvas }) => {
    const added = canvas.getByText('追加')
    const removed = canvas.getByText('削除')
    await expect(
      removed.getBoundingClientRect().top - added.getBoundingClientRect().top,
    ).toBeLessThan(160)
    await expect(
      canvas.getByRole('group', { name: /には承認が必要です/ }).getBoundingClientRect().height,
    ).toBeLessThan(800)
    await expect(canvas.queryByText('理由')).toBeNull()
    await userEvent.click(canvas.getByText('変更後の全文'))
    await expect(canvas.getAllByText(/出典を添えて答えてください。/).at(-1)).toBeVisible()
  }}
/>

<Story
  name="Read only"
  args={{
    call: { ...pendingApproval, grantTarget: pendingApproval.toolName },
    readOnly: true,
    onresolve: fn(),
  }}
  play={async ({ canvas }) => {
    await expect(
      canvas.getByText('承認・拒否するにはエージェントを再開してください。'),
    ).toBeVisible()
    await expect(canvas.getByRole('button', { name: '承認' })).toBeDisabled()
    await expect(canvas.getByRole('button', { name: '拒否' })).toBeDisabled()
  }}
/>

<Story
  name="Expired and noted"
  asChild
  play={async ({ canvas }) => {
    await expect(canvas.queryAllByText(/には承認が必要です/)).toHaveLength(0)
    await expect(canvas.getByText('期限が切れました')).toBeVisible()
    await expect(canvas.getByText('拒否しました 本番環境のため不可')).toBeVisible()
  }}
>
  <div class="flex flex-col gap-3">
    <ApprovalRequest call={{ ...pendingApproval, state: 'expired' }} onresolve={noop} />
    <ApprovalRequest
      toolLabel="GitHub · リリースを作成"
      call={{
        ...pendingApproval,
        approvalId: 'approval-denied',
        state: 'denied',
        operatorNote: '本番環境のため不可',
      }}
      onresolve={noop}
    />
  </div>
</Story>

<Story
  name="Contact"
  args={{
    recipientName: '調査担当',
    call: {
      ...pendingApproval,
      grantTarget: undefined,
      toolName: 'contact_agent',
      argumentsJson: JSON.stringify({
        target: '019abf00-0000-7000-8000-000000000001',
        message: '資料の出典と更新日を確認してください。',
      }),
    },
  }}
  play={async ({ canvas }) => {
    await expect(canvas.getByText('調査担当への依頼内容')).toBeVisible()
    await expect(canvas.getByText('資料の出典と更新日を確認してください。')).toBeVisible()
    expect(canvas.queryByText(/019abf00/)).toBeNull()
  }}
/>
