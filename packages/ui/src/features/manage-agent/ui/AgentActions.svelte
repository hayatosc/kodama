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

  let asked = $state<keyof typeof MOVE_CONFIRMATION>()
  let confirming = $state(false)
</script>

{#each movesOf(agent, agents) as action (action)}
  <Button
    {size}
    variant={action === 'delete' ? 'destructive' : size === 'sm' ? 'ghost' : 'secondary'}
    aria-haspopup={confirms(action) ? 'dialog' : undefined}
    onclick={() => {
      if (!confirms(action)) {
        void reportMove(agent, action, onchanged)
        return
      }
      asked = action
      confirming = true
    }}
  >
    {MOVE_WORDS[action]}
  </Button>
{/each}

{#if asked}
  <AgentMoveDialog bind:open={confirming} {agent} action={asked} {onchanged} />
{/if}
