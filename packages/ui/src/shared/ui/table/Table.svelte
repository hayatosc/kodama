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
    /**
     * Names the scroll area around the table; usually the caption's text. Keyboard users can
     * focus the area and scroll it with the arrow keys when the table is wider than its column.
     */
    label: string
  } = $props()

  /**
   * Chrome leaves a control that is already partly in view where it is when it takes focus, so a
   * button at the area's edge would stay cut off with its focus ring.
   */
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

<!--
  A native table in a scroll area (responsive-table guide): the area scrolls sideways when the
  table is wider than its column, which words never break to avoid (the reset's
  `overflow-wrap: anywhere` would let every column shrink to one character), the header row stays on top while it scrolls, and the area is
  a named region that takes keyboard focus while it scrolls, so it can be scrolled without a mouse.
-->
<div
  role="region"
  aria-label={label}
  data-slot="table-container"
  class="relative w-full overflow-x-auto rounded-lg"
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
