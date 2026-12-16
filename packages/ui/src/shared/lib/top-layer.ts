/**
 * Helpers for native top-layer elements (`<dialog>` and `[popover]`): closing a dialog after its
 * exit transition, click-outside closing where `<dialog closedby>` is missing, and placing a
 * popover by its trigger where anchor positioning is missing. None of these features is Baseline
 * yet (`overlay`, `closedby`, anchor positioning), so these are the fallbacks the platform needs.
 *
 * @module
 */

let displayTransition: boolean | undefined

/**
 * Whether `display` really transitions. Firefox parses `transition-behavior: allow-discrete` but
 * hides the element at once, so a `CSS.supports` check alone is not enough.
 */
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

/** Whether the browser keeps a closing element in the top layer while its transition runs. */
export function supportsTopLayerExit(): boolean {
  return CSS.supports('overlay', 'auto') && canTransitionDisplay()
}

/**
 * Whether `animation` still has time to run. A zero-length animation's `finished` promise can
 * stay pending, and waiting on it holds the dialog open.
 */
function stillRunning(animation: Animation): boolean {
  if (animation.playState === 'finished' || animation.playState === 'idle') return false
  const duration = animation.effect?.getComputedTiming().duration
  return typeof duration === 'number' && duration > 0
}

/**
 * Closes a dialog with its exit transition. Where the top layer cannot hold the element during
 * the transition, `data-closing` plays it while the dialog is still open, and the dialog closes
 * once its animations settle (at most two seconds later).
 */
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
    // Reopened while the exit was running.
    if (!dialog.hasAttribute('data-closing')) return
    dialog.removeAttribute('data-closing')
  }
  dialog.close()
}

/** Whether a pointer event landed outside the dialog's box, on its backdrop. */
function outside(event: PointerEvent, dialog: HTMLDialogElement): boolean {
  const box = dialog.getBoundingClientRect()
  return (
    event.clientX < box.left ||
    event.clientX > box.right ||
    event.clientY < box.top ||
    event.clientY > box.bottom
  )
}

/**
 * Closes a modal dialog when a press both starts and ends on its backdrop, for browsers without
 * `closedby="any"`. Requiring both ends keeps a text selection that ends outside from closing it.
 *
 * @returns A function that removes the listeners, or nothing where `closedby` is supported.
 */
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
  dialog.addEventListener('pointerdown', down)
  dialog.addEventListener('pointerup', up)
  return () => {
    dialog.removeEventListener('pointerdown', down)
    dialog.removeEventListener('pointerup', up)
  }
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * Wraps Tab and Shift+Tab at the ends of a modal dialog's focusable descendants.
 * Chromium's sequential navigation inside a modal dialog briefly stops on `body`
 * at the wrap point (observed in e2e: last focusable -> BODY -> first); handling
 * the wrap explicitly keeps focus inside without that dead stop. Nested dialogs
 * compose because the innermost handler runs first and marks the event defaulted.
 */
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

/** Where a popover sits relative to its trigger. */
type Placement = 'below-start' | 'below-center' | 'below-end' | 'above-center'

/**
 * Places an open popover by its trigger with fixed coordinates, for browsers without anchor
 * positioning (the menu guide's fallback). It flips to the other side and clamps to the viewport
 * when it would overflow. Where anchor positioning exists it does nothing, and the CSS places it.
 */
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
