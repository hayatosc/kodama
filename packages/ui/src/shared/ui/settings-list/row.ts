/**
 * The look every settings row shares.
 *
 * @module
 */

import { cn } from '#shared/lib/utils.js'

/**
 * A row: 40px or taller, the label at the left and one thing at the right, with a 1px line above
 * every row but the first.
 */
export const settingsRow = cn(
  'flex min-h-10 items-center justify-between gap-3 border-t ps-3 pe-2 text-sm first:border-t-0',
)
