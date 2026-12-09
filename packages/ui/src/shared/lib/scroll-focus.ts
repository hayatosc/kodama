/**
 * Keyboard access to scroll areas whose content has no control to focus.
 *
 * @module
 */

import type { Attachment } from 'svelte/attachments'

/**
 * Makes the area a Tab stop only while its content overflows it, so a keyboard can scroll what a
 * pointer can, and an area that fits adds no stop that does nothing.
 */
export const focusableWhileScrolling: Attachment<HTMLElement> = (area) => {
  const update = (): void => {
    if (area.scrollWidth > area.clientWidth || area.scrollHeight > area.clientHeight)
      area.tabIndex = 0
    else area.removeAttribute('tabindex')
  }
  const resize = new ResizeObserver(update)
  const observeSizes = (): void => {
    resize.disconnect()
    resize.observe(area)
    for (const child of area.children) resize.observe(child)
  }
  const content = new MutationObserver(() => {
    observeSizes()
    update()
  })
  content.observe(area, { childList: true, subtree: true, characterData: true })
  observeSizes()
  update()
  return () => {
    resize.disconnect()
    content.disconnect()
  }
}
