<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import Label from '../label/Label.svelte'
  import type { ComponentProps } from 'svelte'

  let {
    ref = $bindable(null),
    class: className,
    ...restProps
  }: ComponentProps<typeof Label> = $props()
</script>

<Label
  bind:ref
  data-slot="field-label"
  class={cn(
    'group-data-[orientation=horizontal]/field:cursor-pointer group-data-[orientation=horizontal]/field:after:absolute group-data-[orientation=horizontal]/field:after:inset-0',
    className,
  )}
  {...restProps}
/>
