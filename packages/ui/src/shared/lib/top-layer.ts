import { on } from 'svelte/events'

let displayTransition: boolean | undefined

function canTransitionDisplay(): boolean {
  if (displayTransition !== undefined) return displayTransition
  if (!CSS.supports('transition-behavior', 'allow-discrete')) {
    displayTransition = false
    return displayTransition
  }
  const probe = document.createElement('div')
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;'
  document.body.append(probe)
  const before = getComputedStyle(probe).display
  probe.style.display = 'none'
  displayTransition = before === 'block' && getComputedStyle(probe).display === 'block'
  probe.remove()
  return displayTransition
}

export function supportsTopLayerExit(): boolean {
  return CSS.supports('overlay', 'auto') && canTransitionDisplay()
}

function stillRunning(animation: Animation): boolean {
  if (animation.playState === 'finished' || animation.playState === 'idle') return false
  const duration = animation.effect?.getComputedTiming().duration
  return typeof duration === 'number' && duration > 0
}

export async function closeDialog(dialog: HTMLDialogElement): Promise<void> {
  if (!dialog.open) return
  if (!supportsTopLayerExit()) {
    dialog.setAttribute('data-closing', '')
    const animations = dialog.getAnimations({ subtree: true }).filter(stillRunning)
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map((animation) => animation.finished)),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ])
    }
    if (!dialog.hasAttribute('data-closing')) return
    dialog.removeAttribute('data-closing')
  }
  dialog.close()
}

function outside(event: PointerEvent, dialog: HTMLDialogElement): boolean {
  const box = dialog.getBoundingClientRect()
  return (
    event.clientX < box.left ||
    event.clientX > box.right ||
    event.clientY < box.top ||
    event.clientY > box.bottom
  )
}

export function closeOnBackdrop(
  dialog: HTMLDialogElement,
  close: () => void,
): (() => void) | undefined {
  if ('closedBy' in HTMLDialogElement.prototype) return undefined
  let pressedOutside = false
  const down = (event: PointerEvent): void => {
    pressedOutside = outside(event, dialog)
  }
  const up = (event: PointerEvent): void => {
    if (pressedOutside && outside(event, dialog)) close()
  }
  const stopDown = on(dialog, 'pointerdown', down)
  const stopUp = on(dialog, 'pointerup', up)
  return () => {
    stopDown()
    stopUp()
  }
}

/** Safari 18 leaves dialogs and popovers open on Escape while a text field inside them has focus. */
export function leavesTextField(event: KeyboardEvent): boolean {
  return (
    event.key === 'Escape' &&
    !event.defaultPrevented &&
    !event.isComposing &&
    (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
  )
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export function containTab(element: HTMLElement, event: KeyboardEvent): void {
  if (event.key !== 'Tab' || event.defaultPrevented) return
  const focusable = [...element.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
    (candidate) => candidate.getClientRects().length > 0,
  )
  const first = focusable[0]
  const last = focusable.at(-1)
  if (first === undefined || last === undefined) return
  if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  } else if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  }
}

type Placement = 'below-start' | 'below-center' | 'below-end' | 'above-center'

function popoverLimits(popover: HTMLElement) {
  const style = getComputedStyle(document.documentElement)
  const spacing = (side: string) => (parseFloat(style.getPropertyValue(`--safe-${side}`)) || 0) + 8
  return {
    left: spacing('left'),
    top: spacing('top'),
    right: innerWidth - spacing('right') - popover.offsetWidth,
    bottom: innerHeight - spacing('bottom') - popover.offsetHeight,
  }
}

export function placePopoverAt(
  popover: HTMLElement,
  x: number,
  y: number,
  limits = popoverLimits(popover),
): void {
  popover.style.left = `${Math.max(limits.left, Math.min(x, limits.right))}px`
  popover.style.bottom = 'auto'
  popover.style.top = `${Math.max(limits.top, Math.min(y, limits.bottom))}px`
}

export function placeWithoutAnchor(
  popover: HTMLElement,
  trigger: Element | null,
  placement: Placement,
  gap = 4,
): void {
  if (CSS.supports('(position-area: block-end) and (scrollbar-color: auto)') || !trigger) return
  placeByTrigger(popover, trigger, placement, gap)
}

export function placeByTrigger(
  popover: HTMLElement,
  trigger: Element,
  placement: Placement,
  gap = 4,
): void {
  const anchor = trigger.getBoundingClientRect()
  const limits = popoverLimits(popover)
  const below = anchor.bottom + gap
  const above = anchor.top - gap - popover.offsetHeight
  const fitsBelow = below <= limits.bottom
  const fitsAbove = above >= limits.top
  if (!fitsBelow && !fitsAbove) {
    const before = anchor.left - gap - popover.offsetWidth
    const after = anchor.right + gap
    if (before >= limits.left || after <= limits.right) {
      placePopoverAt(popover, before >= limits.left ? before : after, anchor.top, limits)
      return
    }
  }
  const opensAbove =
    placement === 'above-center' ? fitsAbove || !fitsBelow : !fitsBelow && fitsAbove
  const left =
    placement === 'below-start'
      ? anchor.left
      : placement === 'below-end'
        ? anchor.right - popover.offsetWidth
        : anchor.left + (anchor.width - popover.offsetWidth) / 2
  placePopoverAt(popover, left, opensAbove ? above : below, limits)
  if (opensAbove && fitsAbove) {
    popover.style.top = 'auto'
    popover.style.bottom = `${innerHeight - anchor.top + gap}px`
  }
}
