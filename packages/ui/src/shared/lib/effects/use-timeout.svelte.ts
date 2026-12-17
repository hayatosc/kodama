/**
 * Reactive one-shot timer backed by `$effect`. Schedules `callback` after `getDelay()` ms;
 * returning `null` cancels any pending timer, and `callback` runs untracked.
 *
 * @module
 */
import { untrack } from 'svelte'

/** Schedules `callback` after `getDelay()` ms whenever the tracked delay updates. */
export function useTimeout(callback: () => void, getDelay: () => number | null): void {
  $effect(() => {
    const delay = getDelay()
    if (delay === null) return
    const id = setTimeout(() => {
      untrack(callback)
    }, delay)
    return () => clearTimeout(id)
  })
}
