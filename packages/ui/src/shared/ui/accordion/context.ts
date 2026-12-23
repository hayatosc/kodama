import { createContext } from 'svelte'

type AccordionState = {
  readonly name: string | undefined
}

const [getState, setAccordionState, hasState] = createContext<AccordionState>()
export { setAccordionState }

export function getAccordionState(): AccordionState | undefined {
  return hasState() ? getState() : undefined
}
