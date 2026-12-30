import { SvelteMap } from 'svelte/reactivity'
import { answerWithin } from './answer-within.js'
import { readAgain } from './read-again.js'
import type { RemoteQuery } from '$app/server'

type Read = Pick<RemoteQuery<unknown>, 'loading' | 'catch' | 'refresh'>

/** A read that hangs must not hold the next one, nor whoever waits for it. */
function answered(read: Promise<unknown>): Promise<unknown> {
  return answerWithin(read).catch(() => undefined)
}

export function createQueryRefresh<Key = void>(queryFor: (key: Key) => Read) {
  type Reading = { upcoming: PromiseWithResolvers<void> | undefined }
  const pending = new SvelteMap<Key, Reading>()

  async function drain(key: Key, query: Read, reading: Reading): Promise<void> {
    if (query.loading) await answered(query.catch(() => undefined))
    while (reading.upcoming) {
      const read = reading.upcoming
      reading.upcoming = undefined
      await answered(readAgain(query))
      if (reading.upcoming === undefined) pending.delete(key)
      read.resolve()
    }
  }

  /** Resolves with the first read that starts after the call, even if more reads follow. */
  function refresh(key: Key): Promise<void> {
    const active = pending.get(key)
    if (active) return (active.upcoming ??= Promise.withResolvers<void>()).promise
    const query = queryFor(key)
    const first = Promise.withResolvers<void>()
    const reading: Reading = { upcoming: first }
    pending.set(key, reading)
    void drain(key, query, reading)
    return first.promise
  }

  return { refresh, pending: (key: Key) => pending.has(key) }
}
