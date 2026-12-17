import { untrack } from 'svelte'

export function useMount(callback: () => void | (() => void)): void {
  $effect(() => untrack(callback))
}
