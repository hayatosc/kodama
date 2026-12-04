import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'
import {
  createApplyGate,
  createOutbox,
  createSaveQueue,
  createSettingsBases,
  shows,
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

  /** Loads settings that must not be stale. */
  function load(
    bases: ReturnType<typeof createSettingsBases<string>>,
    ...args: [string, number, string]
  ) {
    const base = bases.loaded(...args)
    if (!base) throw new Error('stale load')
    return base
  }

  test('a save queued for one agent builds on its version after another agent is loaded', async () => {
    const bases = createSettingsBases(same)
    const saves = createSaveQueue()
    const written: number[] = []
    const write = async (from: { version: number }) => {
      written.push(from.version)
      return { version: from.version + 1 }
    }
    const typedOn = load(bases, a, 1, 'gpt')
    saves.schedule(async () => {
      await bases.save(a, typedOn, 'claude', write)
      return 'saved'
    }, 600)
    load(bases, b, 7, 'gpt')
    expect(await saves.settle()).toBe('saved')
    expect(written).toEqual([1])
  })

  test('a queued edit follows the saves before it in its chain', async () => {
    const bases = createSettingsBases(same)
    const saves = createSaveQueue()
    const written: number[] = []
    const write = async (from: { version: number }) => {
      written.push(from.version)
      return { version: from.version + 1 }
    }
    const typedOn = load(bases, a, 1, 'gpt')
    saves.schedule(async () => {
      await bases.save(a, typedOn, 'claude', write)
      return 'saved'
    }, 0)
    await vi.advanceTimersByTimeAsync(0)
    saves.schedule(async () => {
      await bases.save(a, typedOn, 'claude+tools', write)
      return 'saved'
    }, 0)
    expect(await saves.settle()).toBe('saved')
    expect(written).toEqual([1, 2])
  })

  test('a queued edit keeps its version when the pane loads one stored elsewhere meanwhile', async () => {
    const bases = createSettingsBases(same)
    const saves = createSaveQueue()
    const held = deferred<SaveResult>()
    const written: number[] = []
    const typedOn = load(bases, a, 1, 'gpt')
    saves.schedule(() => held.promise, 0)
    await vi.advanceTimersByTimeAsync(0)
    saves.schedule(async () => {
      await bases.save(a, typedOn, 'gpt+tools', async (from) => {
        written.push(from.version)
        throw new Error('409')
      })
      return 'saved'
    }, 0)
    // Another tab stored v2 with another model, and the pane read it before the queued save ran.
    load(bases, a, 2, 'claude')
    held.resolve('saved')
    expect(await saves.settle()).toBe('unsaved')
    expect(written).toEqual([1])
  })

  test('writes nothing for an edit that asks for the stored settings', async () => {
    const bases = createSettingsBases(same)
    const write = vi.fn(async () => ({ version: 2 }))
    expect(await bases.save(a, load(bases, a, 1, 'gpt'), 'gpt', write)).toBeUndefined()
    expect(write).not.toHaveBeenCalled()
  })

  test('refuses a read older than a version stored here', async () => {
    const bases = createSettingsBases(same)
    const write = vi.fn(async (from: { version: number }) => ({ version: from.version + 1 }))
    await bases.save(a, load(bases, a, 1, 'gpt'), 'claude', write)
    expect(bases.loaded(a, 1, 'gpt')).toBeUndefined()
    expect(bases.loaded(a, 2, 'claude')).toMatchObject({ version: 2, edit: 'claude' })
  })

  test('a new chain after a read does not follow a save of an older chain', async () => {
    const bases = createSettingsBases(same)
    const write = vi.fn(async (from: { version: number }) => ({ version: from.version + 1 }))
    const first = load(bases, a, 1, 'gpt')
    const reread = load(bases, a, 1, 'gpt')
    await bases.save(a, first, 'claude', write)
    await expect(bases.save(a, reread, 'gemini', write)).resolves.toMatchObject({
      base: { version: 2 },
    })
    expect(write.mock.calls.map(([from]) => from.version)).toEqual([1, 1])
  })
})

describe('shows', () => {
  test('only the settings a failed save was built on are in doubt', () => {
    const builtOn = { chain: 1, version: 1, edit: 'gpt' }
    expect(shows(builtOn, builtOn)).toBe(true)
    expect(shows({ chain: 2, version: 2, edit: 'claude' }, builtOn)).toBe(false)
    expect(shows({ chain: 1, version: 2, edit: 'claude' }, builtOn)).toBe(false)
    expect(shows(undefined, builtOn)).toBe(false)
  })
})

describe('createApplyGate', () => {
  const agentId = '019abf00-0000-7000-8000-000000000001'

  /** A registry whose reads return a list of states, the last repeating. */
  function registry(...states: AppliedState[]) {
    let reads = 0
    let current: AppliedState | undefined
    const refresh = async () => {
      current = states[Math.min(reads, states.length - 1)]
      reads += 1
    }
    return { refresh, versions: () => current, reads: () => reads }
  }

  const options = { attempts: 3, intervalMs: 1, wait: async () => {} }

  test('waits for a version stored while the agent was busy until the agent applies it', async () => {
    const { refresh, versions, reads } = registry(
      { desiredVersion: 2, appliedVersion: 1 },
      { desiredVersion: 2, appliedVersion: 1 },
      { desiredVersion: 2, appliedVersion: 2 },
    )
    const gate = createApplyGate(refresh, versions, options)
    gate.saved(agentId, 2, false)
    expect(await gate.applied(agentId)).toBe(true)
    expect(reads()).toBe(3)
  })

  test('reads the registry again before letting a send through', async () => {
    // The page read 1/1; another tab has stored v2 since, which the agent has not applied.
    let cached: AppliedState = { desiredVersion: 1, appliedVersion: 1 }
    const gate = createApplyGate(
      async () => {
        cached = { desiredVersion: 2, appliedVersion: 1 }
      },
      () => cached,
      options,
    )
    expect(await gate.applied(agentId, 1)).toBe(false)
  })

  test('holds back a version the registry shows unapplied though nothing was saved here', async () => {
    const { refresh, versions } = registry({ desiredVersion: 2, appliedVersion: 1 })
    expect(await createApplyGate(refresh, versions, options).applied(agentId)).toBe(false)
  })

  test('holds back the version the pane shows when the registry has not caught up to it', async () => {
    const { refresh, versions } = registry({ desiredVersion: 1, appliedVersion: 1 })
    const gate = createApplyGate(refresh, versions, options)
    expect(await gate.applied(agentId, 2)).toBe(false)
    expect(await gate.applied(agentId, 1)).toBe(true)
  })

  test('stops waiting at once for a version the agent failed to apply', async () => {
    const { refresh, versions, reads } = registry({ desiredVersion: 2, appliedVersion: 1 })
    const gate = createApplyGate(refresh, versions, options)
    gate.saved(agentId, 2, true)
    expect(await gate.applied(agentId)).toBe(false)
    expect(reads()).toBe(1)
  })

  test('keeps waiting for a newer version pending after an older one failed', async () => {
    const { refresh, versions, reads } = registry(
      { desiredVersion: 3, appliedVersion: 1 },
      { desiredVersion: 3, appliedVersion: 1 },
      { desiredVersion: 3, appliedVersion: 3 },
    )
    const gate = createApplyGate(refresh, versions, options)
    gate.saved(agentId, 2, true)
    expect(await gate.applied(agentId)).toBe(true)
    expect(reads()).toBe(3)
  })

  test('a read that fails is retried, not taken as applied', async () => {
    let reads = 0
    const gate = createApplyGate(
      async () => {
        reads += 1
        if (reads === 1) throw new Error('offline')
      },
      () => ({ desiredVersion: 2, appliedVersion: 2 }),
      options,
    )
    expect(await gate.applied(agentId, 2)).toBe(true)
    expect(reads).toBe(2)
  })

  test('a later version applied clears an earlier one that failed', async () => {
    const { refresh, versions } = registry({ desiredVersion: 5, appliedVersion: 5 })
    const gate = createApplyGate(refresh, versions, options)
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
