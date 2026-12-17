<script lang="ts">
  import { on } from 'svelte/events'
  import { anchoredBase } from '#shared/lib/styles.js'
  import { placeWithoutAnchor } from '#shared/lib/top-layer.js'
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import { getDropdownMenuState } from './context.js'
  import { focusFirstItem, menuKeys } from './menu.js'
  import type { Attachment } from 'svelte/attachments'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    ontoggle: onToggleProp,
    children,
    ...restProps
  }: WithElementRef<Omit<HTMLAttributes<HTMLDivElement>, 'id' | 'popover'>> = $props()

  const menu = getDropdownMenuState()

  const register: Attachment<HTMLDivElement> = (element) => {
    menu.content = element
    return () => {
      menu.content = null
    }
  }

  /** Shows or hides the menu when `open` changes in code. */
  const followOpen: Attachment<HTMLDivElement> = (element) => {
    const shown = element.matches(':popover-open')
    if (menu.open && !shown) element.showPopover({ source: menu.trigger ?? undefined })
    if (!menu.open && shown) element.hidePopover()
  }

  /**
   * Closes the menu when focus leaves it and its trigger, such as on Tab, so focus never stays in
   * hidden content. Switching windows keeps the focused element, so it keeps the menu open.
   */
  const closeOnFocusOut: Attachment<HTMLDivElement> = (element) => {
    let frame: number | undefined
    const stop = on(element, 'focusout', () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        frame = undefined
        const focused = document.activeElement
        if (!element.matches(':popover-open')) return
        if (element.contains(focused) || menu.trigger?.contains(focused ?? null)) return
        element.hidePopover()
      })
    })
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      stop()
    }
  }

  /**
   * Keeps `open` in step with the browser. Focus moves here rather than on the command, which
   * fires before the menu opens: a keyboard open enters the menu, and a pointer open focuses
   * the trigger without a ring, so the arrow keys still work.
   */
  function ontoggle(event: ToggleEvent & { currentTarget: HTMLDivElement }): void {
    menu.open = event.newState === 'open'
    if (menu.open) {
      placeWithoutAnchor(event.currentTarget, menu.trigger, 'below-start')
      if (menu.enterOnOpen) focusFirstItem(menu)
      else menu.trigger?.focus({ focusVisible: false })
      menu.enterOnOpen = false
    }
    onToggleProp?.(event)
  }

  const surface = cn(
    'min-w-48 rounded-xl border bg-popover p-1 shadow-lg',
    anchoredBase,
    'anchored:my-1 anchored:position-area-below-start anchored:try-flip',
  )

  const motion = cn(
    'opacity-0 transition-[opacity,translate,display,overlay] transition-discrete duration-150',
    'open:opacity-100 open:duration-100 starting:open:opacity-0',
    'motion-safe:-translate-y-1 motion-safe:open:translate-y-0 motion-safe:starting:open:-translate-y-1',
  )
</script>

<!--
  An auto popover right after its trigger (so browsers add no aria-details), holding the menu's
  focusgroup: one Tab stop, arrow keys between items, and roles inferred by the browser. The
  focusgroup sits on an inner element, since Chromium drops its keys on the popover itself.
  Where focusgroup is missing, the group takes role="menu" and its items role="menuitem".
  The menu sits below its trigger, its implicit anchor (the invoker command sets it), and flips
  when it would overflow (menu guide). Opening and closing fade with a 4px slide under 150ms, the
  slide only without a reduced-motion request.
-->
<div
  bind:this={ref}
  id={menu.id}
  popover="auto"
  data-slot="dropdown-menu-content"
  class={cn(surface, motion, className)}
  {ontoggle}
  {@attach register}
  {@attach followOpen}
  {@attach closeOnFocusOut}
  {...restProps}
>
  <div
    focusgroup="menu nomemory"
    aria-labelledby={`${menu.id}-trigger`}
    class="flex flex-col"
    {@attach menuKeys}
  >
    {@render children?.()}
  </div>
</div>
