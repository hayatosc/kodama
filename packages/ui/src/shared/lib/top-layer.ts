export function supportsTopLayerExit(): boolean {
  return CSS.supports('overlay', 'auto')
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
  popover.style.top = `${Math.max(limits.top, Math.min(y, limits.bottom))}px`
}

export function placeByTrigger(popover: HTMLElement, trigger: Element): void {
  const gap = 4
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
  placePopoverAt(popover, anchor.left, fitsBelow || !fitsAbove ? below : above, limits)
}
