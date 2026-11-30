/**
 * Button styles and props from design/components/Button, shared by Button and the dialog buttons.
 *
 * @module
 */

import { cn, type WithElementRef } from '#shared/lib/utils.js'
import type { HTMLButtonAttributes } from 'svelte/elements'

/** One of the design's four button variants. */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'destructive'

/** One of the four button sizes. */
export type ButtonSize = 'default' | 'sm' | 'icon' | 'icon-sm'

/** A button. Icon-only buttons need `aria-label`. */
export type ButtonProps = WithElementRef<HTMLButtonAttributes> & {
  variant?: ButtonVariant
  size?: ButtonSize
}

const BASE = [
  'inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-transparent',
  'font-semibold whitespace-nowrap select-none',
  'transition-[color,background-color,border-color,opacity,scale]',
  'motion-safe:active:scale-[0.97] motion-reduce:active:opacity-80',
  'disabled:pointer-events-none disabled:opacity-40 disabled:shadow-none',
  'aria-disabled:pointer-events-none aria-disabled:opacity-40',
  "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
]

const VARIANTS: Record<ButtonVariant, string> = {
  /** The one main action of a surface, inverted: black on light, white on dark. */
  primary: 'bg-primary text-primary-foreground shadow-sm hover:opacity-90',
  /** Outlined, for every other action. */
  secondary: 'border-input bg-background shadow-sm hover:bg-accent',
  /** No surface until hover, for actions inside dense parts. */
  ghost: 'bg-transparent hover:bg-accent',
  /** Actions that delete or discard; confirm them first with an AlertDialog. */
  destructive: 'bg-destructive-soft text-destructive hover:opacity-90',
}

const SIZES: Record<ButtonSize, string> = {
  default: 'h-9 px-3',
  sm: 'h-8 rounded-md px-2 text-sm',
  /** A square for one icon; give the button an `aria-label`. */
  icon: 'size-9 p-0',
  'icon-sm': 'size-8 rounded-md p-0',
}

/**
 * Button styles from design/components/Button: four variants and four sizes. Hover changes the
 * fill, a press scales the button down (it dims instead under a reduced-motion request), and
 * keyboard focus draws the base outline ring, so each state looks different.
 */
export function buttonVariants({
  variant = 'primary',
  size = 'default',
}: {
  variant?: ButtonVariant
  size?: ButtonSize
} = {}): string {
  return cn(BASE, VARIANTS[variant], SIZES[size])
}
