/**
 * Badge styles from design/components/StatusBadge.
 *
 * @module
 */

import { cn } from '#shared/lib/utils.js'

/** One of the badge variants. */
export type BadgeVariant = 'neutral' | 'outline' | 'live' | 'running' | 'destructive'

const BASE = [
  'inline-flex h-5.5 w-fit shrink-0 items-center gap-1.5 rounded-md border border-transparent px-2',
  "text-xs font-semibold whitespace-nowrap [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-3",
]

const VARIANTS: Record<BadgeVariant, string> = {
  neutral: 'bg-muted text-muted-foreground',
  outline: 'border-border bg-transparent',
  /** The live color, for something active now. */
  live: 'bg-live-soft text-live',
  /** The running color, for work in progress. */
  running: 'bg-running-soft text-running',
  destructive: 'bg-destructive-soft text-destructive',
}

/**
 * A short label, 22px high, tinted by variant. The transparent border becomes visible in forced
 * colors mode, where the tinted background is removed, so the badge keeps its outline there.
 */
export function badgeVariants({ variant = 'neutral' }: { variant?: BadgeVariant } = {}): string {
  return cn(BASE, VARIANTS[variant])
}
