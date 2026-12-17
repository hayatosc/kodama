import { cn } from '#shared/lib/utils.js'

export const choiceControl = cn(
  'inline-grid size-4 shrink-0 appearance-none place-content-center border border-input bg-background',
  'checked:border-primary checked:bg-primary',
  'invalid:border-destructive',
  'disabled:cursor-not-allowed',
)
