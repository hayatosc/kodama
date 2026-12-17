/**
 * Runs `callback` once on mount (client-only) and executes its optional returned cleanup on
 * unmount. Replaces Svelte 4 `onMount` / `onDestroy` with an untracked `$effect`.
 *
 * @module
 */
import { untrack } from 'svelte'

/** Runs `callback` once when mounted; any returned function runs on unmount. */
export function useMount(callback: () => void | (() => void)): void {
  $effect(() => untrack(callback))
}
