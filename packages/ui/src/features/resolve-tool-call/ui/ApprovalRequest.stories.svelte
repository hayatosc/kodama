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
      slug: 'research',
      systemPrompt: 'You research a topic and report what the sources say, with links.',
      model: { provider: 'openai', modelId: 'gpt-6-luna' },
      avatar: { color: 'violet', accessory: 'mortarboard' },
      permissions: 'web',
    }),
    reason:
      'Tool create_agent requires operator approval before execution. New agent: model openai/gpt-6-luna, permissions web.',
  }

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
</script>

<Story
  name="Default"
  args={{
    call: { ...pendingApproval, grantTarget: pendingApproval.toolName },
    onresolve: fn(),
  }}
  play={async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole('radio', { name: 'この会話中' }))
    await userEvent.click(canvas.getByRole('button', { name: '承認' }))
    await expect(args.onresolve).toHaveBeenCalledWith('approve', { scope: 'session' })
  }}
/>

<Story
  name="GitHub"
  args={{
    toolLabel: 'GitHub · プルリクエストをマージ',
    call: {
      ...pendingApproval,
      toolName: 'mcp_github_merge_pull_request',
      argumentsJson: JSON.stringify({
        owner: 'example',
        repo: 'docs',
        pullNumber: 42,
      }),
    },
    onresolve: fn(),
  }}
  play={async ({ canvas, args }) => {
    await expect(canvas.getByText('GitHub · プルリクエストをマージ')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '拒否' }))
    await expect(args.onresolve).toHaveBeenCalledWith('deny')
  }}
/>

<Story
  name="Resolved"
  asChild
  parameters={{
    docs: {
      description: {
        story: 'Try it: 承認 or 拒否 replaces the buttons with the decision.',
      },
    },
  }}
  play={async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: '承認' }))
    await expect(canvas.getByRole('status')).toHaveTextContent('承認しました')
    await expect(canvas.queryByRole('button', { name: '承認' })).toBeNull()
  }}
>
  <ApprovalRequest
    call={{ ...pendingApproval, state }}
    onresolve={(decision) => (state = decision === 'approve' ? 'approved' : 'denied')}
  />
</Story>

<Story
  name="Create agent"
  args={{ call: createAgentCall, onresolve: fn() }}
  parameters={{
    docs: {
      description: {
        story:
          'The operator can change the proposed avatar and permissions before approving creation.',
      },
    },
  }}
  play={async ({ canvas, args }) => {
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
    await expect(canvas.getByText('期限が切れました')).toBeVisible()
    await expect(canvas.getByText('拒否しました · 本番環境のため不可')).toBeVisible()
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
