import { variants, type VariantProps } from '#shared/lib/utils.js'

export const badgeVariants = variants({
  base: [
    'inline-flex h-5 w-fit shrink-0 items-center gap-1.5 rounded-md border border-transparent px-2',
    'text-xs font-semibold whitespace-nowrap icon:size-3',
  ],
  variants: {
    variant: {
      neutral: 'bg-muted text-muted-foreground',
      outline: 'border-border bg-transparent',
      live: 'bg-live-soft text-live',
      running: 'bg-running-soft text-running',
      destructive: 'bg-destructive-soft text-destructive',
    },
  },
  defaultVariants: {
    variant: 'neutral',
  },
})

export type BadgeVariant = NonNullable<VariantProps<typeof badgeVariants>['variant']>
