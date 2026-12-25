import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

const env = vi.hoisted(() => ({ browser: true }))
vi.mock('$app/env', () => env)

const { createStreamedQuery, createStreamedValue, STREAM_DEADLINE_MS } =
  await import('./streamed-query.svelte.js')

function fakeQuery() {
  let value: string | undefined
  const read = vi.fn(() => value)
  const refresh = vi.fn(async () => {
    value = 'fetched'
  })
  const query = {
    get current() {
      return read()
    },
    error: undefined,
    get loading() {
      return value === undefined
    },
    get ready() {
      return value !== undefined
    },
    set: (next: string) => {
      value = next
    },
    refresh,
    catch: async () => value ?? 'fetched',
  }
  return { query, read, refresh }
}

beforeEach(() => {
  env.browser = true
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('createStreamedQuery', () => {
  test('gives the server its value without running the query', () => {
    env.browser = false
    const { query, read } = fakeQuery()
    const streamed = createStreamedQuery(() => query, { value: 'rendered' })
    expect(streamed.current).toBe('rendered')
    expect(streamed.ready).toBe(true)
    expect(read).not.toHaveBeenCalled()
  })

  test('starts the browser query from the rendered value', () => {
    const { query, refresh } = fakeQuery()
    expect(createStreamedQuery(() => query, { value: 'rendered' }).current).toBe('rendered')
    expect(refresh).not.toHaveBeenCalled()
  })

  test('leaves the query alone until its value arrives', async () => {
    const { query, read } = fakeQuery()
    const { promise, resolve } = Promise.withResolvers<string | undefined>()
    const streamed = createStreamedQuery(() => query, { arriving: promise })
    expect(streamed.current).toBeUndefined()
    expect(streamed.loading).toBe(true)
    expect(read).not.toHaveBeenCalled()
    resolve('streamed')
    await vi.advanceTimersByTimeAsync(0)
    expect(streamed.current).toBe('streamed')
    expect(streamed.loading).toBe(false)
  })

  test('settles only once its value is readable', async () => {
    const { query } = fakeQuery()
    const { promise, resolve } = Promise.withResolvers<string | undefined>()
    const streamed = createStreamedQuery(() => query, { arriving: promise })
    const settled = vi.fn(() => streamed.current)
    const done = streamed.catch(() => undefined).then(settled)
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).not.toHaveBeenCalled()
    resolve('streamed')
    await done
    expect(settled).toHaveReturnedWith('streamed')
  })

  test('hands over to the query when nothing arrives', async () => {
    const { query, read } = fakeQuery()
    const streamed = createStreamedQuery(() => query, { arriving: new Promise(() => {}) })
    await vi.advanceTimersByTimeAsync(STREAM_DEADLINE_MS)
    expect(streamed.current).toBeUndefined()
    expect(read).toHaveBeenCalledOnce()
  })

  test('hands over to the query when the stream breaks', async () => {
    const { query, read } = fakeQuery()
    const streamed = createStreamedQuery(() => query, {
      arriving: Promise.reject(new Error('cut')),
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(streamed.current).toBeUndefined()
    expect(read).toHaveBeenCalledOnce()
  })

  test('keeps a refreshed value over one that arrives later', async () => {
    const { query } = fakeQuery()
    const { promise, resolve } = Promise.withResolvers<string | undefined>()
    const streamed = createStreamedQuery(() => query, { arriving: promise })
    await streamed.refresh()
    resolve('streamed')
    await vi.advanceTimersByTimeAsync(0)
    expect(streamed.current).toBe('fetched')
  })
})

describe('createStreamedValue', () => {
  test('holds a rendered value, or one that arrives later', async () => {
    expect(createStreamedValue({ value: 'rendered' }).current).toBe('rendered')
    const { promise, resolve } = Promise.withResolvers<string | undefined>()
    const streamed = createStreamedValue({ arriving: promise })
    expect(streamed.current).toBeUndefined()
    resolve('streamed')
    await vi.advanceTimersByTimeAsync(0)
    expect(streamed.current).toBe('streamed')
  })

  test('stays empty when the stream breaks', async () => {
    const streamed = createStreamedValue({ arriving: Promise.reject(new Error('cut')) })
    await vi.advanceTimersByTimeAsync(0)
    expect(streamed.current).toBeUndefined()
  })
})
