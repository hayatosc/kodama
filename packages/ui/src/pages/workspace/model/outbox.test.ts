import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'
import { createOutbox, createSaveQueue, type Outgoing } from './outbox.js'

/** A promise and the functions that settle it. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  let reject: (reason: unknown) => void = () => {}
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

type Submit = (message: Outgoing) => Promise<{ submissionId: number }>

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('createSaveQueue', () => {
  test('settling starts the waiting save at once and waits for it', async () => {
    const saves = createSaveQueue()
    const save = deferred<boolean>()
    const started = vi.fn(() => save.promise)
    saves.schedule(started, 600)
    let settled = false
    const settling = saves.settle().finally(() => (settled = true))
    expect(started).toHaveBeenCalledOnce()
    await Promise.resolve()
    expect(settled).toBe(false)
    save.resolve(true)
    expect(await settling).toBe(true)
    await vi.advanceTimersByTimeAsync(600)
    expect(started).toHaveBeenCalledOnce()
  })

  test('reports a save it waited for that failed', async () => {
    const saves = createSaveQueue()
    saves.schedule(async () => {
      throw new Error('409')
    }, 600)
    expect(await saves.settle()).toBe(false)
    expect(await saves.settle()).toBe(true)
    const save = deferred<boolean>()
    saves.schedule(() => save.promise, 600)
    await vi.advanceTimersByTimeAsync(600)
    const settling = saves.settle()
    save.resolve(false)
    expect(await settling).toBe(false)
  })

  test('a save that failed before settling began holds nothing back', async () => {
    const saves = createSaveQueue()
    saves.schedule(async () => false, 600)
    await vi.advanceTimersByTimeAsync(600)
    expect(await saves.settle()).toBe(true)
  })

  test('a withdrawn save never runs', async () => {
    const saves = createSaveQueue()
    const started = vi.fn(async () => true)
    const withdraw = saves.schedule(started, 600)
    withdraw()
    expect(await saves.settle()).toBe(true)
    await vi.advanceTimersByTimeAsync(600)
    expect(started).not.toHaveBeenCalled()
  })
})

describe('createOutbox', () => {
  const agentId = '019abf00-0000-7000-8000-000000000001'
  let count = 0
  const newId = () => `request-${++count}`

  beforeEach(() => {
    count = 0
  })

  test('sends only after the settings edited before it are saved', async () => {
    const saves = createSaveQueue()
    const save = deferred<boolean>()
    saves.schedule(() => save.promise, 600)
    const submit = vi.fn<Submit>(async () => ({ submissionId: 1 }))
    const outbox = createOutbox(() => saves.settle(), submit, newId)
    const sent = outbox.send(agentId, 'ask before fetching', 'steer')
    await Promise.resolve()
    expect(submit).not.toHaveBeenCalled()
    save.resolve(true)
    expect(await sent).toEqual({ status: 'accepted', submissionId: 1 })
    expect(submit).toHaveBeenCalledOnce()
  })

  test('does not start a turn when the save it waited for failed', async () => {
    const saves = createSaveQueue()
    saves.schedule(async () => false, 600)
    const submit = vi.fn<Submit>(async () => ({ submissionId: 1 }))
    const outbox = createOutbox(() => saves.settle(), submit, newId)
    expect(await outbox.send(agentId, 'hello', 'steer')).toEqual({ status: 'unsaved' })
    expect(submit).not.toHaveBeenCalled()
  })

  test('sends a message again under its request ID while its acceptance is unknown', async () => {
    const submit = vi.fn<Submit>(async () => ({ submissionId: 7 }))
    submit.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const outbox = createOutbox(async () => true, submit, newId)
    expect((await outbox.send(agentId, 'hello', 'steer')).status).toBe('failed')
    expect(await outbox.send(agentId, 'hello', 'followUp')).toEqual({
      status: 'accepted',
      submissionId: 7,
    })
    await outbox.send(agentId, 'hello', 'steer')
    await outbox.send(agentId, 'something else', 'steer')
    expect(submit.mock.calls.map(([message]) => message.requestId)).toEqual([
      'request-1',
      'request-1',
      'request-2',
      'request-3',
    ])
  })

  test('a different message after a failure gets its own request ID', async () => {
    const submit = vi.fn<Submit>(async () => ({ submissionId: 1 }))
    submit.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const outbox = createOutbox(async () => true, submit, newId)
    await outbox.send(agentId, 'hello', 'steer')
    await outbox.send(agentId, 'hello, edited', 'steer')
    await outbox.send('019abf00-0000-7000-8000-000000000002', 'hello', 'steer')
    expect(submit.mock.calls.map(([message]) => message.requestId)).toEqual([
      'request-1',
      'request-2',
      'request-3',
    ])
  })
})
