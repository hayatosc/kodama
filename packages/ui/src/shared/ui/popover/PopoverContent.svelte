<script lang="ts">
  import { topLayerFadeScale } from '#shared/lib/styles.js'
  import { variants, type WithElementRef } from '#shared/lib/utils.js'
  import { getPopoverState } from './context.js'
  import type { Attachment } from 'svelte/attachments'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    align = 'start',
    ontoggle: onToggleProp,
    children,
    ...restProps
  }: WithElementRef<Omit<HTMLAttributes<HTMLDivElement>, 'id' | 'popover'>> & {
    align?: 'start' | 'center' | 'end'
  } = $props()

  const popover = getPopoverState()
  let rendered = $state(popover.open)

  const popoverVariants = variants({
    base: [
      'max-w-[calc(100vw-1rem)] min-w-[min(14rem,100vw-1rem)] popover-surface p-1',
      'inset-auto my-1 try-flip',
      topLayerFadeScale,
    ],
    variants: {
      align: {
        start: 'origin-top-left position-area-below-start',
        center: 'origin-top position-area-below',
        end: 'origin-top-right position-area-below-end',
      },
    },
    defaultVariants: {
      align: 'start',
    },
  })

  const followOpen: Attachment<HTMLDivElement> = (element) => {
    const shown = element.matches(':popover-open')
    if (popover.open && !shown) {
      element.showPopover()
      return
    }
    if (popover.open || !shown) return
    const focusInside = element.contains(document.activeElement)
    element.hidePopover()
    if (focusInside) popover.trigger?.focus()
  }

  function ontoggle(event: ToggleEvent & { currentTarget: HTMLDivElement }): void {
    popover.open = event.newState === 'open'
    if (!popover.open) {
      onToggleProp?.(event)
      return
    }
    event.currentTarget.querySelector<HTMLElement>('[data-autofocus]')?.focus()
    onToggleProp?.(event)
  }
</script>

<div
  bind:this={ref}
  id={popover.id}
  popover="auto"
  data-slot="popover-content"
  data-align={align}
  style:position-anchor={`--${popover.id}`}
  class={popoverVariants({ align, class: className })}
  onbeforetoggle={(event) => {
    if (event.newState === 'open') rendered = true
  }}
  {ontoggle}
  {@attach followOpen}
  {...restProps}
>
  {#if rendered}
    {@render children?.()}
  {/if}
</div>
