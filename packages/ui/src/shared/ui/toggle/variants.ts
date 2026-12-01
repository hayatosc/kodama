/**
 * Toggle styles: a button that stays pressed.
 *
 * @module
 */

import { variants, type VariantProps } from '#shared/lib/utils.js'

/**
 * A toggle button. The pressed state is styled from aria-pressed, so the look and the announced
 * state never disagree. Pressed adds a fill and a border in the input color (3:1 against the
 * page), since the fill alone is too faint; in forced colors mode it takes Highlight.
 */
export const toggleVariants = variants({
  base: [
    'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-transparent',
    'text-sm font-semibold whitespace-nowrap text-muted-foreground select-none',
    'transition-[color,background-color,border-color]',
    'hover:bg-accent hover:text-foreground',
    'aria-pressed:border-input aria-pressed:bg-accent aria-pressed:text-foreground',
    'forced-colors:aria-pressed:bg-highlight forced-colors:aria-pressed:text-highlight-text',
    'disabled:pointer-events-none disabled:opacity-40',
  ],
  variants: {
    variant: {
      plain: '',
      outline: 'border-input bg-background',
    },
    size: {
      default: 'h-9 min-w-9 px-2.5',
      sm: 'h-8 min-w-8 px-2',
    },
  },
  defaultVariants: {
    variant: 'plain',
    size: 'default',
  },
})

type ToggleVariantProps = VariantProps<typeof toggleVariants>

/** One of the toggle looks. */
export type ToggleVariant = NonNullable<ToggleVariantProps['variant']>

/** One of the toggle sizes. */
export type ToggleSize = NonNullable<ToggleVariantProps['size']>
