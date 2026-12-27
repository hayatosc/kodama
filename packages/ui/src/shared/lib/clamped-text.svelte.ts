import { untrack } from 'svelte'
import type { Attachment } from 'svelte/attachments'

export function useClampedText(expected = false) {
  let expanded = $state(false)
  let clipped = $state(expected)

  const measure: Attachment<HTMLElement> = (node) => {
    let frame = 0
    const update = () => {
      if (!expanded) clipped = node.scrollHeight > node.clientHeight
    }
    untrack(update)
    const observer = new ResizeObserver(() => {
      // Showing the disclosure changes the text width. Defer layout changes to the next frame.
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(update)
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
