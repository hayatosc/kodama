import { on } from 'svelte/events'
import { cn, variants } from '#shared/lib/utils.js'
import type { DropdownMenuState } from './context.js'
import type { Attachment } from 'svelte/attachments'

export const CHECKED_CLOSE_DELAY = 300

function supportsFocusgroup(): boolean {
  return typeof HTMLElement !== 'undefined' && 'focusGroup' in HTMLElement.prototype
}

function menuItems(group: Element): HTMLButtonElement[] {
  return [...group.querySelectorAll('button')].filter(
    (item) => item.closest('[focusgroup]') === group && !item.disabled,
  )
}

export function focusFirstItem(menu: DropdownMenuState): void {
  const group = menu.content?.querySelector('[focusgroup]')
  if (group) menuItems(group)[0]?.focus()
}

export function closeMenu(menu: DropdownMenuState, fromPointer: boolean): void {
  menu.trigger?.focus({ focusVisible: !fromPointer })
  if (menu.content?.matches(':popover-open')) menu.content.hidePopover()
}

export const menuKeys: Attachment<HTMLElement> = (group) => {
  const native = supportsFocusgroup()
  if (!native) group.setAttribute('role', 'menu')
  const keys = native ? ['Home', 'End'] : ['ArrowDown', 'ArrowUp', 'Home', 'End']
  return on(group, 'keydown', (event: KeyboardEvent) => {
    if (!keys.includes(event.key)) return
    const items = menuItems(group)
    const current = items.findIndex((item) => item === document.activeElement)
    if (current < 0) return
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : (current + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length
    event.preventDefault()
    items[next]?.focus({ preventScroll: true })
  })
}

export const fallbackItemRole: Attachment<HTMLElement> = (item) => {
  if (!supportsFocusgroup() && !item.hasAttribute('role')) item.setAttribute('role', 'menuitem')
}

export function focusOnPointer(event: PointerEvent & { currentTarget: HTMLElement }): void {
  if (event.pointerType === 'touch') return
  if (document.activeElement !== event.currentTarget) {
    event.currentTarget.focus({ focusVisible: false })
  }
}

export const menuLabel = cn('px-2 pt-1.5 pb-1 text-xs font-semibold text-muted-foreground')

export const menuItemVariants = variants({
  base: [
    'flex min-h-9 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-sm select-none',
    'pointer-coarse:min-h-11',
    'hover:bg-accent focus-visible:bg-accent focus-visible:-outline-offset-2',
    'disabled:pointer-events-none disabled:opacity-40',
    'aria-disabled:cursor-not-allowed aria-disabled:text-muted-foreground aria-disabled:hover:bg-transparent',
    'before:size-4 before:shrink-0 has-icon:before:hidden',
  ],
  variants: {
    variant: {
      default: '',
      destructive: 'text-destructive',
    },
  },
  defaultVariants: {
    variant: 'default',
  },
})
