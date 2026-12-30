import { variants, type VariantProps } from '#shared/lib/utils.js'

export const calloutVariants = variants({
  base: [
    'grid w-full grid-cols-[auto_1fr] items-start gap-y-0.5 rounded-xl border px-4 py-3 text-sm',
    'icon:mt-0.5 has-icon:gap-x-3',
  ],
  variants: {
    variant: {
      neutral: 'bg-card icon:text-muted-foreground',
      live: 'bg-card icon:text-live',
      running: 'bg-card icon:text-running',
      destructive: 'bg-card icon:text-destructive',
    },
  },
  defaultVariants: {
    variant: 'neutral',
  },
})

export type CalloutVariant = NonNullable<VariantProps<typeof calloutVariants>['variant']>
