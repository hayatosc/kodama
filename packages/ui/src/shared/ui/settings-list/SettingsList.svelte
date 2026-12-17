<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    heading,
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLDivElement>> & {
    heading?: string
  } = $props()

  const id = $props.id()
  const headingId = `${id}-heading`
</script>

{#snippet card()}
  <div
    bind:this={ref}
    data-slot="settings-list"
    class={cn('rounded-xl border py-1', className)}
    {...restProps}
  >
    {@render children?.()}
  </div>
{/snippet}

{#if heading}
  <section aria-labelledby={headingId} class="flex flex-col gap-2">
    <h3 id={headingId} class="px-1 text-xs font-normal text-muted-foreground">{heading}</h3>
    {@render card()}
  </section>
{:else}
  {@render card()}
{/if}
