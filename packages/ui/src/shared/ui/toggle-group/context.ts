import { createContext } from 'svelte'
import type { ToggleSize, ToggleVariant } from '../toggle/variants.js'

type ToggleGroupState = {
  isPressed(value: string): boolean
  press(value: string): void
  readonly variant: ToggleVariant
  readonly size: ToggleSize
  readonly disabled: boolean
}

export const [getToggleGroupState, setToggleGroupState] = createContext<ToggleGroupState>()
