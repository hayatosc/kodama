import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { coalescingRunner, serialQueue } from './serial.ts'
import { seededRng } from '../testing/property.ts'

afterEach(() => vi.restoreAllMocks())

function deferred() {
  let resolve = (): void => {}
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('serialQueue', () => {
  it('starts each operation after the previous one settles, even when it failed', async () => {
    const serial = serialQueue()
    const order: string[] = []
    const gate = deferred()

    const first = serial(async () => {
      await gate.promise
      order.push('first')
      throw new Error('first failed')
    })
    const second = serial(async () => {
      order.push('second')
      return 2
    })
    gate.resolve()

    await expect(first).rejects.toThrow('first failed')
    await expect(second).resolves.toBe(2)
    expect(order).toEqual(['first', 'second'])
  })
})

describe('coalescingRunner', () => {
  it('runs once more after the current run when started while running', async () => {
    const gates = [deferred(), deferred()]
    let runs = 0
    const runner = coalescingRunner(async () => {
      const gate = gates[runs]
      runs += 1
      await gate?.promise
    }, 'test')

    runner.start()
    runner.start()
    runner.start()
    expect(runner.running()).toBe(true)
    expect(runs).toBe(1)

    gates[0]?.resolve()
    await vi.waitFor(() => expect(runs).toBe(2))
    gates[1]?.resolve()
    await vi.waitFor(() => expect(runner.running()).toBe(false))
    expect(runs).toBe(2)
  })

  it('logs a failed run with its label and can start again', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    let runs = 0
    const runner = coalescingRunner(async () => {
      runs += 1
      throw new Error('boom')
    }, 'Runner failed')

    runner.start()
    await vi.waitFor(() => expect(runner.running()).toBe(false))
    runner.start()
    await vi.waitFor(() => expect(runs).toBe(2))

    expect(logged).toHaveBeenCalledWith('Runner failed', 'Error')
  })
})

function serialApp() {
  const serial = serialQueue()
  let issued = 0
  let active = 0
  let maxActive = 0
  const order: number[] = []
  return {
    async enqueue(fail: boolean): Promise<{ ticket: number; ok: boolean }> {
      issued += 1
      const ticket = issued
      let ok = true
      await serial(async () => {
        active += 1
        maxActive = Math.max(maxActive, active)
        try {
          await Promise.resolve()
          order.push(ticket)
        } finally {
          active -= 1
        }
        if (fail) {
          ok = false
          throw new Error('boom')
        }
      }).catch(() => undefined)
      return { ticket, ok }
    },
    snap: () => ({ issued, order: [...order], maxActive, active }),
  }
}

function coalesceApp() {
  let starts = 0
  let runs = 0
  let active = 0
  let maxActive = 0
  const runner = coalescingRunner(async () => {
    runs += 1
    active += 1
    maxActive = Math.max(maxActive, active)
    try {
      await Promise.resolve()
      await Promise.resolve()
    } finally {
      active -= 1
    }
  }, 'serial concurrent test')
  return {
    start: () => {
      starts += 1
      runner.start()
      return starts
    },
    running: () => runner.running(),
    snap: () => ({ starts, runs, maxActive, active, running: runner.running() }),
  }
}

async function flush(running: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 1000 && running(); attempt += 1) await Promise.resolve()
}

describe('serialQueue under seeded concurrent sequences', () => {
  it('runs every operation once, in order, without overlap', async () => {
    const rng = seededRng(0x5e21a1)
    for (let trial = 0; trial < 200; trial += 1) {
      const app = serialApp()
      const count = 1 + Math.floor(rng() * 8)
      const fails = Array.from({ length: count }, () => rng() < 1 / 3)
      const replies = await Promise.all(fails.map((fail) => app.enqueue(fail)))
      const snapshot = app.snap()
      expect(snapshot.maxActive, `trial ${trial}: never overlaps`).toBeLessThanOrEqual(1)
      expect(snapshot.active, `trial ${trial}: idle at the end`).toBe(0)
      expect(snapshot.order, `trial ${trial}: every op in order`).toEqual(
        Array.from({ length: snapshot.issued }, (_, index) => index + 1),
      )
      expect(
        replies.map((reply) => reply.ok),
        `trial ${trial}: reply ok flags`,
      ).toEqual(fails.map((fail) => !fail))
    }
  })
})

describe('coalescingRunner under seeded concurrent sequences', () => {
  it('collapses starts issued while running into exactly one extra run', async () => {
    const rng = seededRng(0xc0a1e5)
    for (let trial = 0; trial < 200; trial += 1) {
      const app = coalesceApp()
      const rounds = 1 + Math.floor(rng() * 6)
      let expectedRuns = 0
      for (let round = 0; round < rounds; round += 1) {
        const starts = Math.floor(rng() * 3)
        for (let index = 0; index < starts; index += 1) app.start()
        expectedRuns += starts === 0 ? 0 : starts === 1 ? 1 : 2
        await flush(app.running)
        const snapshot = app.snap()
        expect(
          snapshot.maxActive,
          `trial ${trial} round ${round}: never overlaps`,
        ).toBeLessThanOrEqual(1)
        expect(snapshot.running, `trial ${trial} round ${round}: idle`).toBe(false)
        expect(snapshot.runs, `trial ${trial} round ${round}: collapsed runs`).toBe(expectedRuns)
      }
    }
  })
})
