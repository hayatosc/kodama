<script lang="ts">
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { MOVE_CONFIRMATION, MOVE_WORDS } from '../model/agent.js'
  import { reportMove } from '../model/lifecycle.js'
  import type { AgentSummary } from '@kodama/agents/protocol'

  let {
    open = $bindable(),
    agent,
    action,
    onchanged,
    onclose,
  }: {
    open: boolean
    agent: AgentSummary
    action: keyof typeof MOVE_CONFIRMATION
    onchanged: (agentId: string) => Promise<void>
    onclose?: () => void
  } = $props()
</script>

<AlertDialog.Root bind:open>
  <AlertDialog.Content {onclose}>
    <AlertDialog.Header>
      <AlertDialog.Title>{agent.displayName} を{MOVE_WORDS[action]}しますか？</AlertDialog.Title>
      <AlertDialog.Description>{MOVE_CONFIRMATION[action]}</AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
      <AlertDialog.Action
        variant={action === 'delete' ? 'destructive' : 'primary'}
        onclick={() => void reportMove(agent, action, onchanged)}
      >
        {MOVE_WORDS[action]}
      </AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
