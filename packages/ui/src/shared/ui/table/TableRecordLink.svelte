<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right'
  import { cn } from '#shared/lib/utils.js'
  import type { Snippet } from 'svelte'
  import type { HTMLAnchorAttributes, HTMLButtonAttributes } from 'svelte/elements'

  type Shared = { children: Snippet }
  let {
    href,
    class: className,
    children,
    ...restProps
  }: Shared &
    (
      | (HTMLAnchorAttributes & { href: string })
      | (Omit<HTMLButtonAttributes, 'type'> & { href?: undefined })
    ) = $props()

  const style = $derived(
    cn(
      'flex min-h-8 w-fit max-w-full items-center gap-2 rounded-md p-0 text-start font-semibold wrap-anywhere underline-offset-4 hover:underline pointer-coarse:min-h-10',
      className,
    ),
  )
</script>

<svelte:element
  this={href === undefined ? 'button' : 'a'}
  {href}
  type={href === undefined ? 'button' : undefined}
  data-slot="table-record-link"
  class={style}
  {...restProps}
>
  {@render children()}
  <ChevronRight
    class="size-3.5 shrink-0 text-muted-foreground"
    strokeWidth={1.75}
    aria-hidden="true"
  />
</svelte:element>
