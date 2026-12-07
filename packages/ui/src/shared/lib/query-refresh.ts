/** Serialized rereads of a remote query across navigation and mutation completions. @module */
import { SvelteMap } from 'svelte/reactivity'
import { readAgain } from './read-again.js'
import type { RemoteQuery } from '$app/server'

type Read = Pick<RemoteQuery<unknown>, 'loading' | 'catch' | 'refresh'>

/** Distinct proxies for the same query argument share a cache entry, hence the argument key. */
export function createQueryRefresh<Key = void>(queryFor: (key: Key) => Read) {
  const pending = new SvelteMap<Key, Promise<void>>()
  const trailing = new Set<Key>()

  function refresh(key: Key): Promise<void> {
    const active = pending.get(key)
    if (active) {
      trailing.add(key)
      return active
    }
    const query = queryFor(key)
    async function drain(): Promise<void> {
      try {
        // The first render may already have started a read, before any explicit refresh.
        if (query.loading) await query.catch(() => undefined)
        do {
          trailing.delete(key)
          await readAgain(query)
        } while (trailing.has(key))
      } finally {
        pending.delete(key)
      }
    }
    const done = drain()
    pending.set(key, done)
    return done
  }

  return { refresh, pending: (key: Key) => pending.has(key) }
}
