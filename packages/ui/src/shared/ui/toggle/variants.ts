import { variants, type VariantProps } from '#shared/lib/utils.js'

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

export type ToggleVariant = NonNullable<ToggleVariantProps['variant']>

export type ToggleSize = NonNullable<ToggleVariantProps['size']>
