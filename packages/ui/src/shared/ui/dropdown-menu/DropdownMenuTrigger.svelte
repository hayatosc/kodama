<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import { Button, type ButtonProps } from '#shared/ui/button/index.js'
  import { getDropdownMenuState } from './context.js'
  import { focusFirstItem } from './menu.js'
  import type { Attachment } from 'svelte/attachments'

  let {
    ref = $bindable(null),
    variant = 'secondary',
    class: className,
    onpointerdown,
    onclick,
    onkeydown,
    ...restProps
  }: ButtonProps = $props()

  const menu = getDropdownMenuState()
  let pressed = false

  const register: Attachment<HTMLButtonElement> = (element) => {
    menu.trigger = element
    return () => {
      menu.trigger = null
    }
  }

  function pointerdown(event: PointerEvent & { currentTarget: HTMLButtonElement }): void {
    onpointerdown?.(event)
    if (event.pointerType === 'touch') return
    event.preventDefault()
    pressed = true
  }

  function click(event: MouseEvent & { currentTarget: HTMLButtonElement }): void {
    onclick?.(event)
    menu.enterOnOpen = !pressed && event.detail === 0
    pressed = false
  }

  function keydown(event: KeyboardEvent & { currentTarget: HTMLButtonElement }): void {
    onkeydown?.(event)
    if (event.key !== 'ArrowDown' || event.defaultPrevented) return
    event.preventDefault()
    if (menu.open) {
      focusFirstItem(menu)
      return
    }
    pressed = false
    event.currentTarget.click()
  }
</script>

<Button
  bind:ref
  id={`${menu.id}-trigger`}
  data-slot="dropdown-menu-trigger"
  {variant}
  aria-haspopup="menu"
  aria-expanded={menu.open}
  commandfor={menu.id}
  command="toggle-popover"
  class={cn(variant !== 'primary' && 'aria-expanded:bg-accent', className)}
  onpointerdown={pointerdown}
  onclick={click}
  onkeydown={keydown}
  {@attach register}
  {...restProps}
/>
