import { createContext } from 'svelte'

type FieldState = {
  readonly id: string
  readonly invalid: boolean
  described: boolean
  erred: boolean
}

const [getState, setFieldState, hasState] = createContext<FieldState>()
export { setFieldState }

export function getFieldState(): FieldState | undefined {
  return hasState() ? getState() : undefined
}

type FieldControlAttributes = {
  id: string | undefined
  'aria-describedby': string | undefined
  'aria-invalid': boolean | 'true' | 'false' | 'grammar' | 'spelling' | undefined
}

export function fieldControlAttributes(
  field: FieldState | undefined,
  own: {
    id?: string | null
    'aria-describedby'?: string | null
    'aria-invalid'?: boolean | 'true' | 'false' | 'grammar' | 'spelling' | null
  },
): FieldControlAttributes {
  const describedBy = [
    own['aria-describedby'],
    field?.described ? `${field.id}-description` : undefined,
    field?.erred ? `${field.id}-error` : undefined,
  ].filter((id) => typeof id === 'string' && id !== '')
  return {
    id: own.id ?? (field ? `${field.id}-control` : undefined),
    'aria-describedby': describedBy.length > 0 ? describedBy.join(' ') : undefined,
    'aria-invalid': own['aria-invalid'] ?? (field?.invalid ? true : undefined),
  }
}
