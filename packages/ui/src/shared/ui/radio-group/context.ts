import { createContext } from 'svelte'

type RadioGroupState = {
  readonly name: string
  value: string | undefined
  readonly disabled: boolean
}

export const [getRadioGroupState, setRadioGroupState] = createContext<RadioGroupState>()
