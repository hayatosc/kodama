import type { Attachment } from 'svelte/attachments'

export function useClampedText() {
  let expanded = $state(false)
  let clipped = $state(false)

  const measure: Attachment<HTMLElement> = (node) => {
    let frame = 0
    const observer = new ResizeObserver(() => {
      // Showing the disclosure changes the text width. Defer layout changes to the next frame.
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (!expanded) clipped = node.scrollHeight > node.clientHeight
      })
    })
    observer.observe(node)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }

  return {
    measure,
    get clipped() {
      return clipped
    },
    get expanded() {
      return expanded
    },
    set expanded(value: boolean) {
      expanded = value
    },
  }
}
