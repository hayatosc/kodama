import { tick } from 'svelte'
import { on } from 'svelte/events'
import type { Attachment } from 'svelte/attachments'

const INPUT_SCROLL_MS = 1000
const NEAR_LATEST_PX = 64

export function createFollowLatest() {
  let atLatest = $state(true)
  let scroller: HTMLElement | undefined
  let resumeCurrent: (() => void) | undefined
  let settleCurrent: ((slack: number) => void) | undefined

  const follow: Attachment<HTMLElement> = (content) => {
    const viewport = content.parentElement
    if (!viewport) return
    scroller = viewport
    const readBack = Math.max(0, -viewport.scrollTop)
    viewport.classList.remove('flex', 'flex-col-reverse')
    let following = readBack <= 1
    atLatest = following
    let followedTop = 0
    let followedHeight = 0
    let lastInput = -Infinity
    if (!following) viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight - readBack
    const publish = (value: boolean) => {
      following = value
      if (atLatest !== value) atLatest = value
    }
    const updatePosition = () => {
      if (!following) return
      viewport.scrollTop = viewport.scrollHeight
      followedTop = viewport.scrollTop
      followedHeight = viewport.scrollHeight
    }
    const settle = (slack = 1) => {
      publish(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= slack)
      updatePosition()
    }
    const onscroll = () => {
      if (following && viewport.scrollTop >= followedTop) {
        updatePosition()
        return
      }
      // Shrinking content makes the browser scroll on its own, which looks like reading back.
      const resized = viewport.scrollHeight !== followedHeight
      const behind = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop
      const nudged = resized && behind <= viewport.clientHeight
      if (following && nudged && performance.now() - lastInput > INPUT_SCROLL_MS) updatePosition()
      else settle()
    }
    const observer = new ResizeObserver(updatePosition)
    observer.observe(content)
    observer.observe(viewport)
    const stopScroll = on(viewport, 'scroll', onscroll)
    const noteInput = () => {
      lastInput = performance.now()
    }
    const stopInput = (['wheel', 'touchmove', 'pointerdown', 'keydown'] as const).map((type) =>
      on(viewport, type, noteInput, { passive: true }),
    )
    const resume = () => {
      publish(true)
      updatePosition()
    }
    resumeCurrent = resume
    settleCurrent = settle
    updatePosition()
    return () => {
      if (scroller === viewport) scroller = undefined
      if (resumeCurrent === resume) resumeCurrent = undefined
      if (settleCurrent === settle) settleCurrent = undefined
      stopScroll()
      for (const stop of stopInput) stop()
      observer.disconnect()
    }
  }

  return {
    follow,
    get following() {
      return atLatest
    },
    get scroller() {
      return scroller
    },
    resume: () => resumeCurrent?.(),
    settle() {
      const settle = settleCurrent
      settle?.(NEAR_LATEST_PX)
      // Rows skipped by content-visibility take their real height only once they are painted.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (settle === settleCurrent) settle?.(NEAR_LATEST_PX)
        }),
      )
    },
    async keepPosition(anchorSelector: string, prepend: () => Promise<unknown>): Promise<void> {
      const viewport = scroller
      const anchor = viewport?.querySelector(anchorSelector)
      if (!viewport || !anchor) {
        await prepend()
        return
      }
      const offset = () => anchor.getBoundingClientRect().top - viewport.getBoundingClientRect().top
      const top = viewport.scrollTop
      const before = offset()
      await prepend()
      await tick()
      const movedMeanwhile = viewport !== scroller || viewport.scrollTop !== top
      if (!movedMeanwhile && !atLatest && anchor.isConnected)
        viewport.scrollTop += offset() - before
    },
  }
}
