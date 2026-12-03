/**
 * Announcing a message to assistive technology: with `ariaNotify` where the browser has it, and
 * otherwise through a visually hidden polite live region.
 *
 * @module
 */

const REGION_ID = 'kodama-announcer'

/** The live region of the fallback, created on first use. */
function liveRegion(): HTMLElement {
  const existing = document.getElementById(REGION_ID)
  if (existing) return existing
  const region = document.createElement('div')
  region.id = REGION_ID
  region.className = 'sr-only'
  region.setAttribute('aria-live', 'polite')
  document.body.append(region)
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
