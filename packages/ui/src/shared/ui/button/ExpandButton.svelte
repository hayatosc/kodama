<script lang="ts">
  import ChevronDown from '@lucide/svelte/icons/chevron-down'
  import { cn } from '#shared/lib/utils.js'
  import Button from './Button.svelte'
  import type { Snippet } from 'svelte'

  let {
    expanded = $bindable(false),
    expandLabel,
    collapseLabel = expandLabel,
    controls,
    iconOnly = false,
    leading,
    class: className,
  }: {
    expanded?: boolean
    expandLabel: string
    collapseLabel?: string
    controls?: string
    iconOnly?: boolean
    leading?: Snippet
    class?: string
  } = $props()

  const label = $derived(expanded ? collapseLabel : expandLabel)
</script>

<Button
  variant="ghost"
  size={iconOnly ? 'icon-sm' : 'sm'}
  class={cn(iconOnly && 'rounded-full', className)}
  aria-label={iconOnly ? label : undefined}
  aria-controls={controls}
  aria-expanded={expanded}
  onclick={() => (expanded = !expanded)}
>
  {#if !iconOnly}
    {@render leading?.()}{label}
  {/if}
  <ChevronDown class={cn('size-4', expanded && 'rotate-180')} aria-hidden="true" />
</Button>
