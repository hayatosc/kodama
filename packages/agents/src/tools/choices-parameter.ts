import { arr, obj, str } from '@earendil-works/pi-schema'

export const choicesParameter = arr(
  obj({
    label: str({ minLength: 1, maxLength: 100 }),
    detail: str({ minLength: 1, maxLength: 1000 }),
  }),
  { minItems: 1, maxItems: 8 },
)
