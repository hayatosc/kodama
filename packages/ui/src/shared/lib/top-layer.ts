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

export function placeWithoutAnchor(
  popover: HTMLElement,
  trigger: Element | null,
  placement: Placement,
  gap = 4,
): void {
  if (CSS.supports('position-area', 'block-end') || !trigger) return
  const anchor = trigger.getBoundingClientRect()
  const box = popover.getBoundingClientRect()
  const margin = 8
  const below = anchor.bottom + gap
  const above = anchor.top - gap - box.height
  const fitsBelow = below + box.height <= innerHeight - margin
  const fitsAbove = above >= margin
  const top =
    placement === 'above-center'
      ? fitsAbove || !fitsBelow
        ? above
        : below
      : fitsBelow || !fitsAbove
        ? below
        : above
  const left =
    placement === 'below-start'
      ? anchor.left
      : placement === 'below-end'
        ? anchor.right - box.width
        : anchor.left + (anchor.width - box.width) / 2
  popover.style.left = `${Math.min(Math.max(left, margin), innerWidth - box.width - margin)}px`
  popover.style.top = `${Math.min(Math.max(top, margin), innerHeight - box.height - margin)}px`
}
