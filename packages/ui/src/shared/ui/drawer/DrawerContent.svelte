<script lang="ts">
  import { on } from 'svelte/events'
  import { Drawer as DrawerPrimitive } from 'vaul-svelte'
  import { cn } from '#shared/lib/utils.js'

  let {
    ref = $bindable(null),
    class: className,
    children,
    onInteractOutside,
    ...restProps
  }: DrawerPrimitive.ContentProps = $props()

  function nestedDismissal(element: HTMLElement) {
    const body = element.ownerDocument.body
    return on(body, 'keydown', (event) => {
      if (event.key !== 'Escape') return
      if (event.target === body) {
        if (element.querySelector('dialog:modal')) event.stopPropagation()
        return
      }
      if (!event.composedPath().includes(element)) return
      if (
        event.defaultPrevented ||
        element.querySelector(':is(dialog:modal, :popover-open, select:open)')
      ) {
        event.stopPropagation()
      }
    })
  }
</script>

<DrawerPrimitive.Portal>
  <DrawerPrimitive.Overlay
    data-slot="drawer-overlay"
    class="fixed inset-0 z-50 bg-black/32 motion-reduce:animate-none!"
  />
  <DrawerPrimitive.Content
    bind:ref
    data-slot="drawer-content"
    onInteractOutside={(event) => {
      if (event.target instanceof Element && event.target.closest('[data-slot="toaster"]'))
        event.preventDefault()
      onInteractOutside?.(event)
    }}
    class={cn(
      'group/drawer fixed z-50 flex flex-col bg-background text-foreground shadow-lg outline-none',
      'motion-reduce:animate-none! motion-reduce:transition-none!',
      'data-[vaul-drawer-direction=bottom]:inset-x-0 data-[vaul-drawer-direction=bottom]:bottom-0 data-[vaul-drawer-direction=bottom]:max-h-[calc(100dvh-max(3rem,var(--safe-top)))] data-[vaul-drawer-direction=bottom]:rounded-t-3xl data-[vaul-drawer-direction=bottom]:pr-(--safe-right) data-[vaul-drawer-direction=bottom]:pb-safe data-[vaul-drawer-direction=bottom]:pl-(--safe-left)',
      'data-[vaul-drawer-direction=top]:inset-x-0 data-[vaul-drawer-direction=top]:top-0 data-[vaul-drawer-direction=top]:max-h-[calc(100dvh-3rem)] data-[vaul-drawer-direction=top]:rounded-b-3xl',
      'data-[vaul-drawer-direction=right]:inset-y-0 data-[vaul-drawer-direction=right]:right-0 data-[vaul-drawer-direction=right]:max-w-[calc(100%-3rem)] data-[vaul-drawer-direction=right]:pt-(--safe-top) data-[vaul-drawer-direction=right]:pr-(--safe-right) data-[vaul-drawer-direction=right]:pb-(--safe-bottom)',
      'data-[vaul-drawer-direction=left]:inset-y-0 data-[vaul-drawer-direction=left]:left-0 data-[vaul-drawer-direction=left]:max-w-[calc(100%-3rem)] data-[vaul-drawer-direction=left]:pt-(--safe-top) data-[vaul-drawer-direction=left]:pb-(--safe-bottom) data-[vaul-drawer-direction=left]:pl-(--safe-left)',
      className,
    )}
    {...restProps}
  >
    <div
      aria-hidden="true"
      class="hidden shrink-0 justify-center pt-3 pb-1 group-data-[vaul-drawer-direction=bottom]/drawer:flex"
    >
      <div class="h-1 w-10 rounded-full bg-input"></div>
    </div>
    <div
      {@attach nestedDismissal}
      class="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain"
    >
      {@render children?.()}
    </div>
  </DrawerPrimitive.Content>
</DrawerPrimitive.Portal>
