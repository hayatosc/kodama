<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf'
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

<Story name="Default" />

<Story
  name="GitHub"
  args={{
    toolLabel: 'GitHub · プルリクエストを作成',
    call: {
      ...pendingApproval,
      toolName: 'create_pull_request',
      grantTarget: 'example/docs',
      argumentsJson: JSON.stringify({
        owner: 'example',
        repo: 'docs',
        head: 'docs/setup',
        base: 'main',
        title: 'Update setup guide',
      }),
    },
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
>
  <ApprovalRequest
    call={{ ...pendingApproval, state }}
    onresolve={(decision) => (state = decision === 'approve' ? 'approved' : 'denied')}
  />
</Story>

<Story
  name="Create agent"
  args={{ call: createAgentCall }}
  parameters={{
    docs: {
      description: {
        story: 'The operator can change the proposed permissions before approving creation.',
      },
    },
  }}
/>
