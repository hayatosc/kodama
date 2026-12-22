<script lang="ts">
  import CheckIcon from '@lucide/svelte/icons/check'
  import { Command as CommandPrimitive } from 'bits-ui'
  import { cn } from '#shared/lib/utils.js'

  let {
    ref = $bindable(null),
    class: className,
    checked = false,
    children,
    ...restProps
  }: CommandPrimitive.ItemProps & {
    checked?: boolean
  } = $props()
</script>

<CommandPrimitive.Item
  bind:ref
  data-slot="command-item"
  class={cn(
    'flex min-h-9 items-center gap-2 rounded-lg px-2 py-1.5 text-sm outline-none select-none pointer-coarse:min-h-11',
    'hover:bg-accent data-selected:bg-accent',
    'data-disabled:pointer-events-none data-disabled:text-muted-foreground',
    className,
  )}
  {...restProps}
>
  <span class={cn('min-w-0 flex-1', checked && 'font-semibold')}>{@render children?.()}</span>
  {#if checked}
    <span class="sr-only">（選択中）</span>
    <CheckIcon class="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
  {/if}
</CommandPrimitive.Item>
