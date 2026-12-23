import { createContext } from 'svelte'

const [, setItemGroup, isInItemGroup] = createContext<true>()
export { isInItemGroup }

export function setInItemGroup(): void {
  setItemGroup(true)
}
