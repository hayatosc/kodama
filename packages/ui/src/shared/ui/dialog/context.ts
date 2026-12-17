import { createContext } from 'svelte'

type DialogState = {
  readonly id: string
  open: boolean
  labelled: boolean
  described: boolean
}

export const [getDialogState, setDialogState] = createContext<DialogState>()
