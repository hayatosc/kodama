<script lang="ts">
  import { cn, variants, type WithElementRef } from '#shared/lib/utils.js'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    orientation = 'horizontal',
    decorative = true,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLElement>> & {
    orientation?: 'horizontal' | 'vertical'
    decorative?: boolean
  } = $props()

  const separatorVariants = variants({
    base: 'shrink-0 bg-border',
    variants: {
      orientation: {
        horizontal: 'h-px w-full',
        vertical: 'w-px self-stretch',
      },
    },
    defaultVariants: {
      orientation: 'horizontal',
    },
  })
</script>

{#if !decorative && orientation === 'horizontal'}
  <hr
    bind:this={ref}
    data-slot="separator"
    class={cn('h-px w-full shrink-0 border-0 bg-border', className)}
    {...restProps}
  />
{:else}
  <div
    bind:this={ref}
    data-slot="separator"
    data-orientation={orientation}
    role={decorative ? 'none' : 'separator'}
    aria-orientation={decorative ? undefined : orientation}
    class={separatorVariants({ orientation, class: className })}
    {...restProps}
  ></div>
{/if}
