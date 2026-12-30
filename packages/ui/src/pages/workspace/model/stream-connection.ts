import { on } from 'svelte/events'
import { reconnectDelay, streamOpenDuration } from './connect.js'

// The server sends a ping every 25 seconds, so a longer silence means the connection is dead.
const SILENT_STREAM_MS = 60_000
const SILENCE_CHECK_MS = 10_000
const CUT_NOTICE_MS = 2_000

/** Keeps one EventSource open: after an error, a silence, or the browser going offline and back. */
export function keepStreamOpen(
  url: string,
  handlers: {
    onmessage: (type: 'agent' | 'workspace', data: string) => void
    /** The connection was dropped, so what it delivered may be out of date. */
    ondrop: () => void
    /** The connection was dropped long enough ago to tell the user. */
    oncut: () => void
  },
): { recover: () => void; reopen: () => void; close: () => void } {
  let source: EventSource | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let notice: ReturnType<typeof setTimeout> | undefined
  let heardAt = 0
  let wait = 0

  const drop = () => {
    source?.close()
    source = undefined
    handlers.ondrop()
    notice ??= setTimeout(() => {
      notice = undefined
      handlers.oncut()
    }, CUT_NOTICE_MS)
  }
  const retryLater = (openMs: number) => {
    wait = reconnectDelay(wait, openMs)
    retry = setTimeout(open, wait)
  }
  function open(): void {
    clearTimeout(retry)
    retry = undefined
    const opened = new EventSource(url)
    const openDuration = streamOpenDuration(opened)
    source = opened
    heardAt = Date.now()
    for (const type of ['open', 'ping', 'agent', 'workspace'])
      on(opened, type, () => {
        heardAt = Date.now()
      })
    for (const type of ['agent', 'workspace'] as const)
      on(opened, type, (message) => {
        if (source !== opened) return
        if (message instanceof MessageEvent && typeof message.data === 'string')
          handlers.onmessage(type, message.data)
      })
    on(opened, 'error', () => {
      opened.close()
      if (source !== opened) return
      drop()
      retryLater(openDuration())
    })
  }
  const recover = () => {
    if (!source) return
    drop()
    open()
  }
  const reopen = () => {
    if (source) recover()
    else open()
  }
  const recoverSilent = () => {
    if (Date.now() - heardAt > SILENT_STREAM_MS) recover()
  }
  const reconnectNow = () => {
    if (document.visibilityState === 'hidden') return
    if (retry === undefined) recoverSilent()
    else open()
  }

  open()
  const silence = setInterval(recoverSilent, SILENCE_CHECK_MS)
  const stopListening = [
    on(window, 'online', reconnectNow),
    on(window, 'offline', () => {
      if (!source) return
      drop()
      retryLater(0)
    }),
    on(document, 'visibilitychange', reconnectNow),
  ]
  return {
    recover,
    reopen,
    close() {
      for (const stopEach of stopListening) stopEach()
      clearInterval(silence)
      clearTimeout(notice)
      clearTimeout(retry)
      source?.close()
      source = undefined
    },
  }
}
