import type { Attachment } from 'svelte/attachments'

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
