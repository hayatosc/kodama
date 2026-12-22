<script lang="ts">
  import Pencil from '@lucide/svelte/icons/pencil'
  import Plus from '@lucide/svelte/icons/plus'
  import Sparkles from '@lucide/svelte/icons/sparkles'
  import * as DropdownMenu from '#shared/ui/dropdown-menu/index.js'
  import AgentCreateDialog from './AgentCreateDialog.svelte'
  import AgentPresetDialog from './AgentPresetDialog.svelte'
  import type { AgentSummary } from '@kodama/agents/protocol'

  let {
    variant = 'icon',
    oncreated,
  }: {
    variant?: 'icon' | 'ghost-icon' | 'button'
    oncreated?: (agent: AgentSummary) => void | Promise<void>
  } = $props()

  let presetOpen = $state(false)
  let manualOpen = $state(false)
</script>

<DropdownMenu.Root>
  {#if variant === 'ghost-icon'}
    <DropdownMenu.Trigger
      variant="ghost"
      size="icon-sm"
      class="shrink-0 rounded-full text-muted-foreground hover:text-foreground"
      aria-label="新しいエージェントを作成"
    >
      <Plus class="size-4" aria-hidden="true" strokeWidth={1.75} />
    </DropdownMenu.Trigger>
  {:else if variant === 'icon'}
    <DropdownMenu.Trigger
      variant="secondary"
      size="icon"
      class="shrink-0 rounded-lg"
      aria-label="新しいエージェントを作成"
    >
      <Plus class="size-4" aria-hidden="true" strokeWidth={1.75} />
    </DropdownMenu.Trigger>
  {:else}
    <DropdownMenu.Trigger variant="secondary">
      <Plus class="size-4" aria-hidden="true" strokeWidth={1.75} />
      新しいエージェント
    </DropdownMenu.Trigger>
  {/if}
  <DropdownMenu.Content>
    <DropdownMenu.Item onclick={() => (presetOpen = true)}>
      <Sparkles class="size-4" aria-hidden="true" strokeWidth={1.75} />
      プリセットから作成
    </DropdownMenu.Item>
    <DropdownMenu.Item onclick={() => (manualOpen = true)}>
      <Pencil class="size-4" aria-hidden="true" strokeWidth={1.75} />
      マニュアルで作成
    </DropdownMenu.Item>
  </DropdownMenu.Content>
</DropdownMenu.Root>

<AgentPresetDialog bind:open={presetOpen} {oncreated} />
<AgentCreateDialog bind:open={manualOpen} {oncreated} />
