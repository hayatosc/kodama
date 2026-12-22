<script lang="ts">
  import Pencil from '@lucide/svelte/icons/pencil'
  import Plus from '@lucide/svelte/icons/plus'
  import Sparkles from '@lucide/svelte/icons/sparkles'
  import * as DropdownMenu from '#shared/ui/dropdown-menu/index.js'
  import AgentCreateDialog from './AgentCreateDialog.svelte'
  import AgentPresetDialog from './AgentPresetDialog.svelte'
  import type { AgentCreated } from '../model/creation.svelte.js'

  let {
    variant = 'icon',
    oncreated,
  }: {
    variant?: 'icon' | 'ghost-icon' | 'button'
    oncreated?: AgentCreated
  } = $props()

  const trigger = {
    'ghost-icon': {
      variant: 'ghost',
      size: 'icon-sm',
      class:
        'shrink-0 rounded-full text-muted-foreground hover:text-foreground pointer-coarse:size-11',
    },
    icon: { variant: 'secondary', size: 'icon', class: 'shrink-0 rounded-lg' },
    button: { variant: 'secondary' },
  } as const

  let presetOpen = $state(false)
  let manualOpen = $state(false)
</script>

<DropdownMenu.Root>
  <DropdownMenu.Trigger
    {...trigger[variant]}
    aria-label={variant === 'button' ? undefined : '新しいエージェントを作成'}
  >
    <Plus class="size-4" aria-hidden="true" strokeWidth={1.75} />
    {#if variant === 'button'}新しいエージェント{/if}
  </DropdownMenu.Trigger>
  <DropdownMenu.Content>
    <DropdownMenu.Item onclick={() => (presetOpen = true)}>
      <Sparkles class="size-4" aria-hidden="true" strokeWidth={1.75} />
      プリセットから作成
    </DropdownMenu.Item>
    <DropdownMenu.Item onclick={() => (manualOpen = true)}>
      <Pencil class="size-4" aria-hidden="true" strokeWidth={1.75} />
      名前を付けて作成
    </DropdownMenu.Item>
  </DropdownMenu.Content>
</DropdownMenu.Root>

<AgentPresetDialog bind:open={presetOpen} {oncreated} />
<AgentCreateDialog bind:open={manualOpen} {oncreated} />
