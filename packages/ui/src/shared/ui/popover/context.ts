import { createContext } from 'svelte'

type PopoverState = {
  readonly id: string
  open: boolean
  trigger: HTMLButtonElement | null
}

export const [getPopoverState, setPopoverState] = createContext<PopoverState>()
