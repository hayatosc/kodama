/**
 * Toggle styles: a button that stays pressed.
 *
 * @module
 */

import { cn } from '#shared/lib/utils.js'

/** One of the toggle looks. */
export type ToggleVariant = 'plain' | 'outline'

/** One of the toggle sizes. */
export type ToggleSize = 'default' | 'sm'

const BASE = [
  'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-transparent',
  'text-sm font-semibold whitespace-nowrap text-muted-foreground select-none',
  'transition-[color,background-color,border-color]',
  'hover:bg-accent hover:text-foreground',
  'aria-pressed:border-input aria-pressed:bg-accent aria-pressed:text-foreground',
  'forced-colors:aria-pressed:bg-[Highlight] forced-colors:aria-pressed:text-[HighlightText]',
  'disabled:pointer-events-none disabled:opacity-40',
  "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
]

const VARIANTS: Record<ToggleVariant, string> = {
  plain: '',
  outline: 'border-input bg-background',
}

const SIZES: Record<ToggleSize, string> = {
  default: 'h-9 min-w-9 px-2.5',
  sm: 'h-8 min-w-8 px-2',
}

/**
 * A toggle button. The pressed state is styled from aria-pressed, so the look and the announced
 * state never disagree. Pressed adds a fill and a border in the input color (3:1 against the
 * page), since the fill alone is too faint; in forced colors mode it takes Highlight.
 */
export function toggleVariants({
  variant = 'plain',
  size = 'default',
}: {
  variant?: ToggleVariant
  size?: ToggleSize
} = {}): string {
  return cn(BASE, VARIANTS[variant], SIZES[size])
}
