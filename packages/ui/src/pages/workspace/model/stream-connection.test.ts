import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'
import { keepStreamOpen } from './stream-connection.js'

const opened: FakeSource[] = []

class FakeSource extends EventTarget {
  closed = false
  constructor(readonly url: string) {
    super()
    opened.push(this)
  }
  close(): void {
    this.closed = true
  }
}

describe('keeping the event stream open', () => {
  const handlers = { onmessage: vi.fn(), ondrop: vi.fn(), oncut: vi.fn() }
  let connection: ReturnType<typeof keepStreamOpen>

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    opened.length = 0
    vi.stubGlobal('EventSource', FakeSource)
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }))
    connection = keepStreamOpen('/api/events', handlers)
  })
  afterEach(() => {
    connection.close()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  test('replaces a connection that fell silent, but not one that still pings', () => {
    for (let ping = 0; ping < 6; ping++) {
      vi.advanceTimersByTime(25_000)
      opened[0]?.dispatchEvent(new Event('ping'))
    }
    expect(opened).toHaveLength(1)
    vi.advanceTimersByTime(75_000)
    expect(opened).toHaveLength(2)
    expect(opened[0]?.closed).toBe(true)
  })

  test('checks for a dead connection at once when the page is shown again', () => {
    vi.setSystemTime(Date.now() + 5 * 60_000)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(opened).toHaveLength(2)
  })

  test('drops the connection when the browser goes offline and reopens it when back', () => {
    window.dispatchEvent(new Event('offline'))
    expect(opened[0]?.closed).toBe(true)
    expect(handlers.ondrop).toHaveBeenCalledOnce()
    window.dispatchEvent(new Event('online'))
    expect(opened).toHaveLength(2)
    vi.advanceTimersByTime(1_000)
    expect(opened).toHaveLength(2)
  })

  test('reopens on request, whether the connection hangs or waits for its next attempt', () => {
    connection.reopen()
    expect(opened).toHaveLength(2)
    expect(opened[0]?.closed).toBe(true)
    opened[1]?.dispatchEvent(new Event('error'))
    connection.reopen()
    expect(opened).toHaveLength(3)
    vi.advanceTimersByTime(20_000)
    expect(opened).toHaveLength(3)
  })

  test('tells the user about a cut only after a moment', () => {
    opened[0]?.dispatchEvent(new Event('error'))
    vi.advanceTimersByTime(1_500)
    expect(handlers.oncut).not.toHaveBeenCalled()
    vi.advanceTimersByTime(500)
    expect(handlers.oncut).toHaveBeenCalledOnce()
  })
})
