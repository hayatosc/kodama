import { untrack } from 'svelte'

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
