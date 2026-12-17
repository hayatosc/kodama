import { getContext, setContext } from 'svelte'

const key = Symbol('item-group')

export function setInItemGroup(): void {
  setContext(key, true)
}

export function isInItemGroup(): boolean {
  return getContext<boolean | undefined>(key) === true
}
