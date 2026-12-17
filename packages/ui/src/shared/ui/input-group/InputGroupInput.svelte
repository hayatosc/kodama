<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import Input from '../input/Input.svelte'
  import type { ComponentProps } from 'svelte'

  let {
    ref = $bindable(null),
    value = $bindable(),
    class: className,
    ...restProps
  }: ComponentProps<typeof Input> = $props()
</script>

<Input
  bind:ref
  bind:value
  data-slot="input-group-input"
  class={cn(
    'h-full flex-1 rounded-none border-0 bg-transparent px-2 pointer-coarse:h-full',
    'first:ps-3 last:pe-3 focus-visible:outline-none',
    className,
  )}
  {...restProps}
/>
