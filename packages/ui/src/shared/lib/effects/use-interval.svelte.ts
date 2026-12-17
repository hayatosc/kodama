/**
 * Reactive interval timer backed by `$effect`. Runs `callback` untracked on each tick so state
 * read inside `callback` never restarts the timer; returning `null` from `getDelay` pauses it.
 *
 * @module
 */
import { untrack } from 'svelte'

/** Runs `callback` every `getDelay()` ms while the delay is non-null. */
export function useInterval(callback: () => void, getDelay: () => number | null): void {
  $effect(() => {
    const delay = getDelay()
    if (delay === null) return
    const id = setInterval(() => {
      untrack(callback)
    }, delay)
    return () => clearInterval(id)
  })
}
