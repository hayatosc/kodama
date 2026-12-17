import { variants, type VariantProps } from '#shared/lib/utils.js'

export const itemVariants = variants({
  base: 'flex w-full min-w-0 items-center gap-3 rounded-xl text-start text-sm',
  variants: {
    variant: {
      plain: 'bg-transparent',
      outline: 'border',
      muted: 'bg-muted',
    },
    size: {
      default: 'min-h-14 px-3 py-2.5',
      sm: 'min-h-11 px-2.5 py-1.5',
    },
  },
  defaultVariants: {
    variant: 'plain',
    size: 'default',
  },
})

type ItemVariantProps = VariantProps<typeof itemVariants>

export type ItemVariant = NonNullable<ItemVariantProps['variant']>

export type ItemSize = NonNullable<ItemVariantProps['size']>
