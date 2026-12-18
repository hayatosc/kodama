<script lang="ts">
  import { focusableWhileScrolling } from '#shared/lib/scroll-focus.js'
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import type { HTMLTableAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    label,
    children,
    ...restProps
  }: WithElementRef<HTMLTableAttributes, HTMLTableElement> & {
    label: string
  } = $props()

  function revealKeyboardFocus(event: FocusEvent): void {
    const target = event.target
    if (
      target instanceof Element &&
      target !== event.currentTarget &&
      target.matches(':focus-visible')
    ) {
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }
</script>

<div
  role="region"
  aria-label={label}
  data-slot="table-container"
  class="@container relative w-full overflow-x-auto rounded-lg"
  {@attach focusableWhileScrolling}
  onfocusin={revealKeyboardFocus}
>
  <table
    bind:this={ref}
    data-slot="table"
    class={cn('w-full border-separate border-spacing-0 text-sm wrap-break-word', className)}
    {...restProps}
  >
    {@render children?.()}
  </table>
</div>
