<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLDivElement>> = $props()

  const group = cn(
    'flex h-9 w-full min-w-0 items-center rounded-lg border border-input bg-background pointer-coarse:h-12',
    'has-user-invalid:border-destructive has-aria-invalid:border-destructive',
    'has-disabled:opacity-40',
    'has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring',
  )
</script>

<!--
  An input with addons (icons, text, buttons) inside one border. The group draws the focus ring
  while its input has keyboard focus, and the destructive border while it is invalid.
-->
<div
  bind:this={ref}
  data-slot="input-group"
  role="group"
  class={cn(group, className)}
  {...restProps}
>
  {@render children?.()}
</div>
