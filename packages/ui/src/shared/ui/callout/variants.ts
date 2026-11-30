/**
 * Callout styles: a bordered box whose tint follows its tone.
 *
 * @module
 */

import { cn } from '#shared/lib/utils.js'

/** One of the callout tones. */
export type CalloutVariant = 'neutral' | 'live' | 'running' | 'destructive'

const BASE = [
  'grid w-full grid-cols-[0_1fr] items-start gap-y-0.5 rounded-xl border px-4 py-3 text-sm',
  'has-[>svg]:grid-cols-[16px_1fr] has-[>svg]:gap-x-3 [&>svg]:mt-0.5 [&>svg]:size-4',
]

const VARIANTS: Record<CalloutVariant, string> = {
  neutral: 'bg-card [&>svg]:text-muted-foreground',
  live: 'border-live/30 bg-live-soft [&>svg]:text-live',
  running: 'border-running/30 bg-running-soft [&>svg]:text-running',
  destructive: 'border-destructive/30 bg-destructive-soft [&>svg]:text-destructive',
}

/** A callout's box: an icon column and a text column, tinted by tone. */
export function calloutVariants({
  variant = 'neutral',
}: { variant?: CalloutVariant } = {}): string {
  return cn(BASE, VARIANTS[variant])
}
