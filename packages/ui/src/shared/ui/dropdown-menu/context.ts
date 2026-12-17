import { createContext } from 'svelte'

export type DropdownMenuState = {
  readonly id: string
  open: boolean
  trigger: HTMLButtonElement | null
  content: HTMLDivElement | null
  enterOnOpen: boolean
}

export const [getDropdownMenuState, setDropdownMenuState] = createContext<DropdownMenuState>()

type DropdownMenuRadioState = {
  value: string
}

export const [getDropdownMenuRadioState, setDropdownMenuRadioState] =
  createContext<DropdownMenuRadioState>()
