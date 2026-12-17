import { untrack } from 'svelte'

export function watch<T>(source: () => T, callback: (value: T) => void | (() => void)): void {
  $effect(() => {
    const value = source()
    return untrack(() => callback(value))
  })
}
