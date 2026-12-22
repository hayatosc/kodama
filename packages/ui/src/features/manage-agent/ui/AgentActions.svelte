<script lang="ts">
  import { Button } from '#shared/ui/button/index.js'
  import { MOVE_WORDS, confirms, movesOf, type MOVE_CONFIRMATION } from '../model/agent.js'
  import { reportMove } from '../model/lifecycle.js'
  import AgentMoveDialog from './AgentMoveDialog.svelte'
  import type { AgentSummary } from '@kodama/agents/protocol'

  let {
    agent,
    agents,
    onchanged,
    size = 'default',
  }: {
    agent: AgentSummary
    agents: readonly AgentSummary[] | undefined
    onchanged: (agentId: string) => Promise<void>
    size?: 'sm' | 'default'
  } = $props()

  let confirming = $state<keyof typeof MOVE_CONFIRMATION>()
</script>

{#each movesOf(agent, agents) as action (action)}
  <Button
    {size}
    variant={action === 'delete' ? 'destructive' : 'secondary'}
    aria-haspopup={confirms(action) ? 'dialog' : undefined}
    onclick={() => {
      if (confirms(action)) confirming = action
      else void reportMove(agent, action, onchanged)
    }}
  >
    {MOVE_WORDS[action]}
  </Button>
{/each}

{#if confirming}
  <AgentMoveDialog
    {agent}
    action={confirming}
    {onchanged}
    onclose={() => (confirming = undefined)}
  />
{/if}
