import { on } from 'svelte/events'
import type { Attachment } from 'svelte/attachments'

export type ContextPoint = { x: number; y: number }

export function contextMenu(open: (point?: ContextPoint) => void): Attachment<HTMLElement> {
  return (node) => {
    let pending: AbortController | undefined
    const cancel = () => {
      pending?.abort()
      pending = undefined
    }
    const stopKeys = on(node, 'keydown', (event) => {
      if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return
      event.preventDefault()
      cancel()
      open()
    })
    const stopContext = on(node, 'contextmenu', (event) => {
      event.preventDefault()
      cancel()
      if (!(event instanceof MouseEvent) || event.button === -1) {
        open()
        return
      }
      const point = { x: event.clientX, y: event.clientY }
      if (event.buttons !== 2 || (event instanceof PointerEvent && event.pointerType === 'touch')) {
        open(point)
        return
      }
      // WebKit and Firefox light-dismiss a new popover on the opening pointer's release.
      pending = new AbortController()
      const { signal } = pending
      on(
        window,
        'pointerup',
        (release) => {
          cancel()
          if (release.button === 2) open(point)
        },
        { capture: true, signal },
      )
      on(window, 'pointercancel', cancel, { signal })
      on(window, 'pointerdown', cancel, { signal })
      on(window, 'blur', cancel, { signal })
    })
    return () => {
      cancel()
      stopKeys()
      stopContext()
    }
  }
}
