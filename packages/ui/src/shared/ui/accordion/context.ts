import { getContext, setContext } from 'svelte'

const key = Symbol('accordion')

type AccordionState = {
  readonly name: string | undefined
}

export function setAccordionState(state: AccordionState): void {
  setContext(key, state)
}

export function getAccordionState(): AccordionState | undefined {
  return getContext<AccordionState | undefined>(key)
}
