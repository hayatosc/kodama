/**
 * Announcing a message to assistive technology: with `ariaNotify` where the browser has it, and
 * otherwise through a visually hidden polite live region.
 *
 * @module
 */

/**
 * The live region of the fallback, created on first use, in the topmost modal dialog when one is
 * open: a modal makes everything outside it inert, which silences a region there.
 */
function liveRegion(): HTMLElement {
  const modals = document.querySelectorAll('dialog:modal')
  const container = modals.item(modals.length - 1) ?? document.body
  const existing = container.querySelector<HTMLElement>(':scope > [data-slot="announcer"]')
  if (existing) return existing
  const region = document.createElement('div')
  region.dataset.slot = 'announcer'
  region.className = 'sr-only'
  region.setAttribute('aria-live', 'polite')
  container.append(region)
  return region
}

/** Asks assistive technology to announce `message`. */
export function announce(message: string): void {
  if (document.ariaNotify) {
    document.ariaNotify(message)
    return
  }
  const region = liveRegion()
  // Emptying the region first makes a repeated message a change that is announced again.
  region.textContent = ''
  requestAnimationFrame(() => {
    region.textContent = message
  })
}
