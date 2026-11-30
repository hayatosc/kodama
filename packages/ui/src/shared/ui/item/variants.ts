/**
 * Item styles: a row with media, text, and actions.
 *
 * @module
 */

import { cn } from '#shared/lib/utils.js'

/** One of the item looks. */
export type ItemVariant = 'plain' | 'outline' | 'muted'

/** One of the item densities. */
export type ItemSize = 'default' | 'sm'

const BASE = 'flex w-full min-w-0 items-center gap-3 rounded-xl text-start text-sm'

const VARIANTS: Record<ItemVariant, string> = {
  plain: 'bg-transparent',
  outline: 'border',
  muted: 'bg-muted',
}

const SIZES: Record<ItemSize, string> = {
  default: 'min-h-14 px-3 py-2.5',
  sm: 'min-h-11 px-2.5 py-1.5',
}

/** An item row, plain, outlined, or on muted, at two densities. */
export function itemVariants({
  variant = 'plain',
  size = 'default',
}: {
  variant?: ItemVariant
  size?: ItemSize
} = {}): string {
  return cn(BASE, VARIANTS[variant], SIZES[size])
}
