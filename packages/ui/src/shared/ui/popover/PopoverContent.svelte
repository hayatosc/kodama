<script lang="ts">
  import { anchoredBase, topLayerFadeScale } from '#shared/lib/styles.js'
  import { leavesTextField, placeWithoutAnchor } from '#shared/lib/top-layer.js'
  import { variants, type WithElementRef } from '#shared/lib/utils.js'
  import { getPopoverState } from './context.js'
  import type { Attachment } from 'svelte/attachments'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    align = 'start',
    ontoggle: onToggleProp,
    onkeydown: onKeydownProp,
    children,
    ...restProps
  }: WithElementRef<Omit<HTMLAttributes<HTMLDivElement>, 'id' | 'popover'>> & {
    align?: 'start' | 'center' | 'end'
  } = $props()

  const popover = getPopoverState()

  const popoverVariants = variants({
    base: [
      'min-w-56 popover-surface p-1',
      anchoredBase,
      'anchored:my-1 anchored:try-flip',
      topLayerFadeScale,
    ],
    variants: {
      align: {
        start: 'anchored:origin-top-left anchored:position-area-below-start',
        center: 'anchored:origin-top anchored:position-area-below',
        end: 'anchored:origin-top-right anchored:position-area-below-end',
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

  function onkeydown(event: KeyboardEvent & { currentTarget: HTMLDivElement }): void {
    onKeydownProp?.(event)
    if (event.keyCode === 229 || !leavesTextField(event)) return
    event.preventDefault()
    event.currentTarget.hidePopover()
  }

  function ontoggle(event: ToggleEvent & { currentTarget: HTMLDivElement }): void {
    popover.open = event.newState === 'open'
    if (!popover.open) {
      onToggleProp?.(event)
      return
    }
    placeWithoutAnchor(event.currentTarget, popover.trigger, `below-${align}`)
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
  {ontoggle}
  {onkeydown}
  {@attach followOpen}
  {...restProps}
>
  {@render children?.()}
</div>
