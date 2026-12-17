import { createContext } from 'svelte'

type TooltipState = {
  readonly id: string
  trigger: HTMLElement | null
}

export const [getTooltipState, setTooltipState] = createContext<TooltipState>()
