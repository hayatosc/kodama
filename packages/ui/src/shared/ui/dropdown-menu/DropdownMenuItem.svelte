<script lang="ts">
  import { type WithElementRef } from '#shared/lib/utils.js'
  import { getDropdownMenuState } from './context.js'
  import { closeMenu, fallbackItemRole, focusOnPointer, menuItemVariants } from './menu.js'
  import type { HTMLButtonAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    variant = 'default',
    disabled = false,
    class: className,
    onclick,
    children,
    ...restProps
  }: WithElementRef<Omit<HTMLButtonAttributes, 'type' | 'disabled'>, HTMLButtonElement> & {
    disabled?: boolean
    variant?: 'default' | 'destructive'
  } = $props()

  const menu = getDropdownMenuState()

  function activate(event: MouseEvent & { currentTarget: HTMLButtonElement }): void {
    if (disabled) return
    onclick?.(event)
    if (!event.defaultPrevented) closeMenu(menu, event.detail !== 0)
  }
</script>

<button
  bind:this={ref}
  type="button"
  data-slot="dropdown-menu-item"
  aria-disabled={disabled || undefined}
  class={menuItemVariants({ variant, class: className })}
  onclick={activate}
  onpointermove={focusOnPointer}
  {@attach fallbackItemRole}
  {...restProps}
>
  {@render children?.()}
</button>
