import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'
import {
  createApplyGate,
  createOutbox,
  createSaveQueue,
  createSettingsBases,
  type AppliedState,
  type Outgoing,
  type SaveResult,
} from './outbox.js'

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
    const save = deferred<SaveResult>()
    const started = vi.fn(() => save.promise)
    saves.schedule(started, 600)
    let settled = false
    const settling = saves.settle().finally(() => (settled = true))
    await Promise.resolve()
    expect(started).toHaveBeenCalledOnce()
    expect(settled).toBe(false)
    save.resolve('saved')
    expect(await settling).toBe('saved')
    await vi.advanceTimersByTimeAsync(600)
    expect(started).toHaveBeenCalledOnce()
  })

  test('reports a save it waited for that failed or was not applied', async () => {
    const saves = createSaveQueue()
    saves.schedule(async () => {
      throw new Error('409')
    }, 600)
    expect(await saves.settle()).toBe('unsaved')
    expect(await saves.settle()).toBe('saved')
    const save = deferred<SaveResult>()
    saves.schedule(() => save.promise, 600)
    await vi.advanceTimersByTimeAsync(600)
    const settling = saves.settle()
    save.resolve('unapplied')
    expect(await settling).toBe('unapplied')
  })

  test('starts a save only after the one before it finished', async () => {
    const saves = createSaveQueue()
    const first = deferred<SaveResult>()
    const second = vi.fn(async (): Promise<SaveResult> => 'saved')
    saves.schedule(() => first.promise, 600)
    await vi.advanceTimersByTimeAsync(600)
    saves.schedule(second, 600)
    await vi.advanceTimersByTimeAsync(600)
    expect(second).not.toHaveBeenCalled()
    first.resolve('saved')
    expect(await saves.settle()).toBe('saved')
    expect(second).toHaveBeenCalledOnce()
  })

  test('a save that failed before settling began holds nothing back', async () => {
    const saves = createSaveQueue()
    saves.schedule(async () => 'unsaved', 600)
    await vi.advanceTimersByTimeAsync(600)
    expect(await saves.settle()).toBe('saved')
  })

  test('a withdrawn save never runs', async () => {
    const saves = createSaveQueue()
    const started = vi.fn(async (): Promise<SaveResult> => 'saved')
    const withdraw = saves.schedule(started, 600)
    withdraw()
    expect(await saves.settle()).toBe('saved')
    await vi.advanceTimersByTimeAsync(600)
    expect(started).not.toHaveBeenCalled()
  })
})

describe('createSettingsBases', () => {
  const a = '019abf00-0000-7000-8000-00000000000a'
  const b = '019abf00-0000-7000-8000-00000000000b'
  const same = (x: string, y: string) => x === y

  test('a save queued for one agent builds on its version after another agent is loaded', async () => {
    const bases = createSettingsBases(same)
    const saves = createSaveQueue()
    const written: number[] = []
    const write = async (expectedVersion: number) => {
      written.push(expectedVersion)
      return { version: expectedVersion + 1 }
    }
    bases.loaded(a, 1, 'gpt')
    saves.schedule(async () => {
      await bases.save(a, 'claude', write)
      return 'saved'
    }, 600)
    bases.loaded(b, 7, 'gpt')
    expect(await saves.settle()).toBe('saved')
    saves.schedule(async () => {
      await bases.save(a, 'gemini', write)
      return 'saved'
    }, 600)
    expect(await saves.settle()).toBe('saved')
    expect(written).toEqual([1, 2])
  })

  test('writes nothing for an edit that asks for the stored settings', async () => {
    const bases = createSettingsBases(same)
    const write = vi.fn(async () => ({ version: 2 }))
    bases.loaded(a, 1, 'gpt')
    expect(await bases.save(a, 'gpt', write)).toBeUndefined()
    expect(write).not.toHaveBeenCalled()
  })

  test('keeps a stored version when older settings are read afterwards', async () => {
    const bases = createSettingsBases(same)
    const write = vi.fn(async (expectedVersion: number) => ({ version: expectedVersion + 1 }))
    bases.loaded(a, 1, 'gpt')
    await bases.save(a, 'claude', write)
    bases.loaded(a, 1, 'gpt')
    await bases.save(a, 'gemini', write)
    expect(write.mock.calls.map(([version]) => version)).toEqual([1, 2])
  })

  test('forgets the version after a failed save until the settings are read again', async () => {
    const bases = createSettingsBases(same)
    bases.loaded(a, 1, 'gpt')
    await expect(
      bases.save(a, 'claude', async () => {
        throw new Error('409')
      }),
    ).rejects.toThrow('409')
    await expect(bases.save(a, 'claude', async () => ({ version: 2 }))).rejects.toThrow()
    bases.loaded(a, 3, 'gemini')
    expect(await bases.save(a, 'claude', async (expected) => ({ version: expected + 1 }))).toEqual({
      version: 4,
    })
  })
})

describe('createApplyGate', () => {
  const agentId = '019abf00-0000-7000-8000-000000000001'

  /** Reads the registry from a list of states, the last repeating. */
  function registry(...states: AppliedState[]) {
    const reads: boolean[] = []
    const read = async (_agentId: string, fresh: boolean) => {
      reads.push(fresh)
      return states[Math.min(reads.length - 1, states.length - 1)]
    }
    return { read, reads }
  }

  const options = { attempts: 3, intervalMs: 1, wait: async () => {} }

  test('waits for a version stored while the agent was busy until the agent applies it', async () => {
    const { read, reads } = registry(
      { desiredVersion: 2, appliedVersion: 1 },
      { desiredVersion: 2, appliedVersion: 1 },
      { desiredVersion: 2, appliedVersion: 2 },
    )
    const gate = createApplyGate(read, options)
    gate.saved(agentId, 2, false)
    expect(await gate.applied(agentId)).toBe(true)
    expect(reads).toEqual([false, true, true])
  })

  test('holds back a version the registry shows unapplied though nothing was saved here', async () => {
    const { read } = registry({ desiredVersion: 2, appliedVersion: 1 })
    expect(await createApplyGate(read, options).applied(agentId)).toBe(false)
  })

  test('holds back the version the pane shows when the registry has not caught up to it', async () => {
    const { read } = registry({ desiredVersion: 1, appliedVersion: 1 })
    const gate = createApplyGate(read, options)
    expect(await gate.applied(agentId, 2)).toBe(false)
    expect(await gate.applied(agentId, 1)).toBe(true)
  })

  test('stops waiting at once for a version the agent failed to apply', async () => {
    const { read, reads } = registry({ desiredVersion: 2, appliedVersion: 1 })
    const gate = createApplyGate(read, options)
    gate.saved(agentId, 2, true)
    expect(await gate.applied(agentId)).toBe(false)
    expect(reads).toEqual([false, true])
  })

  test('a later version applied clears an earlier one that failed', async () => {
    const { read } = registry({ desiredVersion: 5, appliedVersion: 5 })
    const gate = createApplyGate(read, options)
    gate.saved(agentId, 4, true)
    gate.saved(agentId, 5, false)
    expect(await gate.applied(agentId)).toBe(true)
  })
})

describe('createOutbox', () => {
  const agentId = '019abf00-0000-7000-8000-000000000001'
  let count = 0
  const newId = () => `request-${++count}`
  const ready = async (): Promise<SaveResult> => 'saved'

  beforeEach(() => {
    count = 0
  })

  test('sends only after the settings edited before it are saved', async () => {
    const saves = createSaveQueue()
    const save = deferred<SaveResult>()
    saves.schedule(() => save.promise, 600)
    const submit = vi.fn<Submit>(async () => ({ submissionId: 1 }))
    const outbox = createOutbox(() => saves.settle(), submit, newId)
    const sent = outbox.send(agentId, 'ask before fetching', 'steer')
    await Promise.resolve()
    expect(submit).not.toHaveBeenCalled()
    save.resolve('saved')
    expect(await sent).toEqual({ status: 'accepted', submissionId: 1 })
    expect(submit).toHaveBeenCalledOnce()
  })

  test('does not start a turn when its settings were not saved or not applied', async () => {
    const submit = vi.fn<Submit>(async () => ({ submissionId: 1 }))
    const unsaved = createOutbox(async () => 'unsaved', submit, newId)
    expect(await unsaved.send(agentId, 'hello', 'steer')).toEqual({ status: 'unsaved' })
    const unapplied = createOutbox(async () => 'unapplied', submit, newId)
    expect(await unapplied.send(agentId, 'hello', 'steer')).toEqual({ status: 'unapplied' })
    expect(submit).not.toHaveBeenCalled()
  })

  test('retries a failed send under its own request ID, whatever was sent in between', async () => {
    const submit = vi.fn<Submit>(async () => ({ submissionId: 7 }))
    submit.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    submit.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const outbox = createOutbox(ready, submit, newId)
    const a = await outbox.send(agentId, 'A', 'steer')
    const b = await outbox.send(agentId, 'B', 'steer')
    if (a.status !== 'failed' || b.status !== 'failed') throw new Error('Both sends should fail')
    expect(await outbox.retry(a.message)).toEqual({ status: 'accepted', submissionId: 7 })
    await outbox.send(agentId, 'A', 'steer')
    expect(submit.mock.calls.map(([message]) => message.requestId)).toEqual([
      'request-1',
      'request-2',
      'request-1',
      'request-3',
    ])
  })

  test('gives the same text sent twice two request IDs, even while the first is in flight', async () => {
    const first = deferred<{ submissionId: number }>()
    const submit = vi.fn<Submit>(async () => ({ submissionId: 2 }))
    submit.mockReturnValueOnce(first.promise)
    const outbox = createOutbox(ready, submit, newId)
    const sending = outbox.send(agentId, 'hello', 'steer')
    await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce())
    expect(await outbox.send(agentId, 'hello', 'steer')).toEqual({
      status: 'accepted',
      submissionId: 2,
    })
    first.resolve({ submissionId: 1 })
    expect(await sending).toEqual({ status: 'accepted', submissionId: 1 })
    expect(submit.mock.calls.map(([message]) => message.requestId)).toEqual([
      'request-1',
      'request-2',
    ])
  })

  test('does not retry a send still in flight', async () => {
    const first = deferred<{ submissionId: number }>()
    const submit = vi.fn<Submit>(() => first.promise)
    const outbox = createOutbox(ready, submit, newId)
    const message: Outgoing = { agentId, content: 'hello', whenBusy: 'steer', requestId: 'kept' }
    const sending = outbox.retry(message)
    await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce())
    expect(await outbox.retry(message)).toEqual({ status: 'sending' })
    first.resolve({ submissionId: 1 })
    await sending
    expect(submit).toHaveBeenCalledOnce()
  })
})
