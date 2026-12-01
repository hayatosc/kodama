/**
 * Callout styles: a bordered box whose tint follows its tone.
 *
 * @module
 */

import { variants, type VariantProps } from '#shared/lib/utils.js'

/** A callout's box: an icon column and a text column, tinted by tone. */
export const calloutVariants = variants({
  base: [
    'grid w-full grid-cols-[auto_1fr] items-start gap-y-0.5 rounded-xl border px-4 py-3 text-sm',
    'icon:mt-0.5 has-icon:gap-x-3',
  ],
  variants: {
    variant: {
      neutral: 'bg-card icon:text-muted-foreground',
      live: 'border-live/30 bg-live-soft icon:text-live',
      running: 'border-running/30 bg-running-soft icon:text-running',
      destructive: 'border-destructive/30 bg-destructive-soft icon:text-destructive',
    },
  },
  defaultVariants: {
    variant: 'neutral',
  },
})

/** One of the callout tones. */
export type CalloutVariant = NonNullable<VariantProps<typeof calloutVariants>['variant']>
