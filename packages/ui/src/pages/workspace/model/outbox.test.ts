import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'
import {
  createApplyGate,
  createOutbox,
  createSaveQueue,
  type AppliedState,
  type Outgoing,
  type SaveResult,
} from './outbox.js'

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

describe('createApplyGate', () => {
  const agentId = '019abf00-0000-7000-8000-000000000001'

  function registry(first: AppliedState, ...rest: AppliedState[]) {
    let reads = 0
    const states = [first, ...rest]
    const versions = async () => states[Math.min(reads++, states.length - 1)] ?? first
    return { versions, reads: () => reads }
  }

  const options = { attempts: 3, intervalMs: 1, wait: async () => {} }

  test('waits for a version stored while the agent was busy until the agent applies it', async () => {
    const { versions, reads } = registry(
      { desiredVersion: 2, appliedVersion: 1 },
      { desiredVersion: 2, appliedVersion: 1 },
      { desiredVersion: 2, appliedVersion: 2 },
    )
    const gate = createApplyGate(versions, options)
    gate.saved(agentId, 2, false)
    expect(await gate.applied(agentId, 1)).toBe(2)
    expect(reads()).toBe(3)
  })

  test('skips the read when the shown version is already the settled one', async () => {
    const { versions, reads } = registry({ desiredVersion: 2, appliedVersion: 2 })
    const gate = createApplyGate(versions, options)
    const settled = { desiredVersion: 1, appliedVersion: 1 }
    expect(await gate.applied(agentId, 1, settled)).toBe(1)
    expect(reads()).toBe(0)
    gate.saved(agentId, 2, false)
    expect(await gate.applied(agentId, 1, settled)).toBe(2)
    expect(reads()).toBe(1)
  })

  test('checks fresh versions for the send target only', async () => {
    const versions = vi.fn(async (id: string) => {
      if (id !== agentId) throw new Error('unrelated agent')
      return { desiredVersion: 2, appliedVersion: 1 }
    })
    const gate = createApplyGate(versions, options)
    expect(await gate.applied(agentId, 1)).toBe('stale')
    expect(versions.mock.calls).toEqual([[agentId]])
  })

  test('a newly applied external version stops sends, queues and retries until a deliberate resend', async () => {
    const { versions } = registry({ desiredVersion: 2, appliedVersion: 2 })
    const gate = createApplyGate(versions, options)
    let shown = 1
    const submit = vi.fn<Submit>(async () => ({ submissionId: 1 }))
    const outbox = createOutbox(() => gate.applied(agentId, shown), submit)
    await outbox.send(agentId, 'private', 'steer')
    await outbox.send(agentId, 'queued', 'followUp')
    await outbox.retry({ agentId, content: 'retry', requestId: 'kept', whenBusy: 'steer' })
    expect(submit).not.toHaveBeenCalled()
    shown = 2
    expect((await outbox.send(agentId, 'private', 'steer')).status).toBe('accepted')
  })

  test('holds back a version the registry shows unapplied though nothing was saved here', async () => {
    const { versions } = registry({ desiredVersion: 2, appliedVersion: 1 })
    expect(await createApplyGate(versions, options).applied(agentId, 2)).toBe('unapplied')
  })

  test('holds back the version the pane shows when the registry has not caught up to it', async () => {
    const { versions } = registry({ desiredVersion: 1, appliedVersion: 1 })
    const gate = createApplyGate(versions, options)
    expect(await gate.applied(agentId, 2)).toBe('unapplied')
    expect(await gate.applied(agentId, 1)).toBe(1)
  })

  test('stops waiting at once for a version the agent failed to apply', async () => {
    const { versions, reads } = registry({ desiredVersion: 2, appliedVersion: 1 })
    const gate = createApplyGate(versions, options)
    gate.saved(agentId, 2, true)
    expect(await gate.applied(agentId, 2)).toBe('unapplied')
    expect(reads()).toBe(1)
  })

  test('keeps waiting for a newer version pending after an older one failed', async () => {
    const { versions, reads } = registry(
      { desiredVersion: 3, appliedVersion: 1 },
      { desiredVersion: 3, appliedVersion: 1 },
      { desiredVersion: 3, appliedVersion: 3 },
    )
    const gate = createApplyGate(versions, options)
    gate.saved(agentId, 2, true)
    expect(await gate.applied(agentId, 3)).toBe(3)
    expect(reads()).toBe(3)
  })

  test('a read that fails is retried, not taken as applied', async () => {
    let reads = 0
    const gate = createApplyGate(async () => {
      reads += 1
      if (reads === 1) throw new Error('offline')
      return { desiredVersion: 2, appliedVersion: 2 }
    }, options)
    expect(await gate.applied(agentId, 2)).toBe(2)
    expect(reads).toBe(2)
  })

  test('a later version applied clears an earlier one that failed', async () => {
    const { versions } = registry({ desiredVersion: 5, appliedVersion: 5 })
    const gate = createApplyGate(versions, options)
    gate.saved(agentId, 4, true)
    gate.saved(agentId, 5, false)
    expect(await gate.applied(agentId, 5)).toBe(5)
  })
})

describe('createOutbox', () => {
  const agentId = '019abf00-0000-7000-8000-000000000001'
  let count = 0
  const newId = () => `request-${++count}`
  const ready = async () => 1

  beforeEach(() => {
    count = 0
  })

  test('sends only after the settings edited before it are saved', async () => {
    const saves = createSaveQueue()
    const save = deferred<SaveResult>()
    saves.schedule(() => save.promise, 600)
    const submit = vi.fn<Submit>(async () => ({ submissionId: 1 }))
    const outbox = createOutbox(
      async () => ((await saves.settle()) === 'saved' ? 1 : 'unsaved'),
      submit,
      newId,
    )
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

  test('passes the observed version through to admission and preserves a stale outcome', async () => {
    const submit = vi.fn(async () => 'stale' as const)
    const outbox = createOutbox(ready, submit, newId)
    expect(await outbox.send(agentId, 'private', 'steer')).toEqual({ status: 'stale' })
    expect(submit).toHaveBeenCalledWith({
      agentId,
      requestId: 'request-1',
      content: 'private',
      whenBusy: 'steer',
      expectedVersion: 1,
    })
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

  test('orders each agent’s admissions even when later settings are ready first', async () => {
    const settings = deferred<number>()
    const admission = deferred<{ submissionId: number }>()
    const submit = vi.fn<Submit>(async ({ content }) =>
      content === 'first' ? admission.promise : { submissionId: 2 },
    )
    const checkSettings = vi.fn(ready).mockImplementationOnce(() => settings.promise)
    const outbox = createOutbox(checkSettings, submit, newId)
    const first = outbox.send(agentId, 'first', 'steer')
    const second = outbox.send(agentId, 'second', 'followUp')
    await outbox.send('other', 'independent', 'steer')
    expect(checkSettings).toHaveBeenCalledTimes(3)
    const calls = () => submit.mock.calls.map(([m]) => m.content)
    expect(calls()).toEqual(['independent'])
    settings.resolve(3)
    await vi.waitFor(() => expect(calls()).toEqual(['independent', 'first']))
    admission.resolve({ submissionId: 1 })
    expect(await Promise.all([first, second])).toEqual([
      { status: 'accepted', submissionId: 1 },
      { status: 'accepted', submissionId: 2 },
    ])
    expect(calls()).toEqual(['independent', 'first', 'second'])
  })

  test('gives the same text sent twice two request IDs, even while the first is in flight', async () => {
    const first = deferred<{ submissionId: number }>()
    const submit = vi.fn<Submit>(async () => ({ submissionId: 2 }))
    submit.mockReturnValueOnce(first.promise)
    const outbox = createOutbox(ready, submit, newId)
    const sending = outbox.send(agentId, 'hello', 'steer')
    await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce())
    const second = outbox.send(agentId, 'hello', 'steer')
    first.resolve({ submissionId: 1 })
    expect(await second).toEqual({ status: 'accepted', submissionId: 2 })
    expect(await sending).toEqual({ status: 'accepted', submissionId: 1 })
    expect(submit.mock.calls.map(([message]) => message.requestId)).toEqual([
      'request-1',
      'request-2',
    ])
  })

  test('Stop withdraws waiting sends, queues and retries only for that agent', async () => {
    const settings = deferred<number>()
    const submit = vi.fn<Submit>(async () => ({ submissionId: 1 }))
    const outbox = createOutbox(() => settings.promise, submit, newId)
    const waiting = [
      outbox.send(agentId, 'send', 'steer'),
      outbox.send(agentId, 'queue', 'followUp'),
      outbox.retry({ agentId, content: 'retry', requestId: 'kept', whenBusy: 'steer' }),
    ]
    const other = outbox.send('other', 'unaffected', 'followUp')
    const cancel = vi.fn(async () => {})
    await outbox.stop(agentId, cancel)
    expect(cancel).toHaveBeenCalledOnce()
    expect(await Promise.all(waiting)).toEqual(
      Array.from({ length: 3 }, () => ({ status: 'stopped' })),
    )
    settings.resolve(2)
    expect((await other).status).toBe('accepted')
    expect(submit.mock.calls.map(([m]) => m.content)).toEqual(['unaffected'])
    expect((await outbox.send(agentId, 'deliberate', 'steer')).status).toBe('accepted')
  })

  test('Stop withdraws an upload immediately and never admits its late result', async () => {
    const upload = deferred<void>()
    const submit = vi.fn<Submit>(async () => ({ submissionId: 1 }))
    const prepare = vi.fn(async (_message: Outgoing, signal: AbortSignal) => {
      await upload.promise
      expect(signal.aborted).toBe(true)
      return []
    })
    const outbox = createOutbox(ready, submit, newId, prepare)
    const file = new File(['body'], 'note.txt')
    const pending = outbox.send(agentId, 'keep', 'followUp', 'upload', [
      { file, filename: file.name, size: file.size },
    ])
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce())
    const cancel = vi.fn(async () => {})
    await outbox.stop(agentId, cancel)
    expect(cancel).toHaveBeenCalledWith(agentId)
    expect(await pending).toEqual({ status: 'stopped' })
    upload.resolve()
    await prepare.mock.results[0]?.value
    expect(submit).not.toHaveBeenCalled()
  })

  test('orders an admission, Stop and a new send without waiting for an unsubmitted message', async () => {
    const settings = deferred<number>()
    const admitted = deferred<{ submissionId: number }>()
    const cancelled = deferred<void>()
    const order: string[] = []
    const outbox = createOutbox(
      vi
        .fn(ready)
        .mockImplementationOnce(ready)
        .mockImplementationOnce(() => settings.promise),
      async ({ content }) => {
        order.push(content)
        return admitted.promise
      },
      newId,
    )
    const first = outbox.send(agentId, 'admit', 'steer')
    await vi.waitFor(() => expect(order).toEqual(['admit']))
    const restored: string[] = []
    const pending = ['waiting', 'settings already ready'].map(async (text) => {
      const outcome = await outbox.send(agentId, text, 'followUp')
      if (outcome.status === 'stopped') restored.push(text)
    })
    const stop = outbox.stop(agentId, async () => {
      order.push('stop')
      await cancelled.promise
    })
    const next = outbox.send(agentId, 'new', 'steer')
    await Promise.all(pending)
    expect(restored).toEqual(['waiting', 'settings already ready'])
    expect(order).toEqual(['admit'])
    admitted.resolve({ submissionId: 1 })
    await first
    await vi.waitFor(() => expect(order).toEqual(['admit', 'stop']))
    cancelled.resolve()
    await stop
    await next
    settings.resolve(2)
    expect(order).toEqual(['admit', 'stop', 'new'])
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
