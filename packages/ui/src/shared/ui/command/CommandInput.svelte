<script lang="ts">
  import SearchIcon from '@lucide/svelte/icons/search'
  import { Command as CommandPrimitive } from 'bits-ui'
  import { cn } from '#shared/lib/utils.js'

  let {
    ref = $bindable(null),
    class: className,
    value = $bindable(''),
    ...restProps
  }: CommandPrimitive.InputProps = $props()

  const wrapper = cn(
    'flex h-10 shrink-0 items-center gap-2 border-b px-3 text-muted-foreground pointer-coarse:h-11',
    'has-focus-visible:border-ring has-focus-visible:inset-shadow-[0_-1px] has-focus-visible:inset-shadow-ring',
  )

  const input = cn(
    'h-full min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none pointer-coarse:text-base',
    'placeholder:text-muted-foreground forced-colors:focus-visible:outline-2 forced-colors:focus-visible:-outline-offset-2 forced-colors:focus-visible:outline-highlight forced-colors:focus-visible:outline-solid',
  )
</script>

<div data-slot="command-input-wrapper" class={wrapper}>
  <SearchIcon class="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
  <CommandPrimitive.Input
    bind:value
    bind:ref
    data-slot="command-input"
    class={cn(input, className)}
    {...restProps}
  />
</div>
