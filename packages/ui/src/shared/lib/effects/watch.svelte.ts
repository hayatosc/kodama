/**
 * Explicit reactive side-effect subscription backed by `$effect`. Evaluates `source` reactively
 * and runs `callback` untracked with the latest value, supporting an optional cleanup function.
 *
 * @module
 */
import { untrack } from 'svelte'

/** Tracks `source()` and runs `callback` untracked whenever its tracked dependencies change. */
export function watch<T>(source: () => T, callback: (value: T) => void | (() => void)): void {
  $effect(() => {
    const value = source()
    return untrack(() => callback(value))
  })
}
