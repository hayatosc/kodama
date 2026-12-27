<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import type { HTMLAttributes } from 'svelte/elements'

  let { class: className, children, ...restProps }: HTMLAttributes<HTMLDivElement> = $props()
</script>

<div
  data-slot="drawer-header"
  class={cn('flex flex-col gap-1.5 p-4 text-start', className)}
  {...restProps}
>
  {@render children?.()}
</div>
