<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import type { HTMLAttributes } from 'svelte/elements'

  let { class: className, children, ...restProps }: HTMLAttributes<HTMLDivElement> = $props()
</script>

<div
  data-slot="drawer-footer"
  class={cn('mt-auto flex flex-wrap justify-end gap-2 p-4', className)}
  {...restProps}
>
  {@render children?.()}
</div>
