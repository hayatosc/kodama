import { cn } from './utils.js'

export const controlDisabled = cn('disabled:cursor-not-allowed disabled:opacity-40')

export const topLayerFadeScale = cn(
  'opacity-0 transition-[opacity,scale,display,overlay] transition-discrete duration-150 motion-reduce:duration-100',
  'shown:opacity-100 starting:shown:opacity-0',
  'motion-safe:scale-96 motion-safe:shown:scale-100 motion-safe:starting:shown:scale-96',
)

export const anchoredBase = cn(
  'anchored:inset-auto',
  'unanchored:fixed unanchored:inset-auto unanchored:m-0',
)
