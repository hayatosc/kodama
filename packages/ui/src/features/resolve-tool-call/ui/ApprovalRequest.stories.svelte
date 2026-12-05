<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import { pendingApproval } from '#testing/workspace.js'
  import ApprovalRequest from './ApprovalRequest.svelte'

  const noop = () => {}

  /** A request to make an agent, with what it would get in the reason. */
  const createAgentCall = {
    ...pendingApproval,
    approvalId: 'approval-create',
    toolName: 'create_agent',
    argumentsJson: JSON.stringify({
      displayName: 'research',
      slug: 'research',
      systemPrompt: 'You research a topic and report what the sources say, with links.',
      model: { provider: 'openai', modelId: 'gpt-6-luna' },
      extraTools: ['current_time'],
    }),
    reason:
      "Tool create_agent requires operator approval before execution. New agent: model openai/gpt-6-luna, this agent's openai credential …a1b2, tools web_search, web_fetch, mcp_registration, send_outbox, create_agent, current_time.",
  }

  const { Story } = defineMeta({
    title: 'Kodama/ApprovalRequest',
    component: ApprovalRequest,
    tags: ['autodocs'],
    args: { call: pendingApproval, onresolve: noop },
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
        story:
          'An agent asked to make another: the reason names the model, the credential it would share, and the tools it would start with.',
      },
    },
  }}
/>
