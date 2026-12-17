import { untrack } from 'svelte'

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
