import { variants, type VariantProps, type WithElementRef } from '#shared/lib/utils.js'
import type { HTMLButtonAttributes } from 'svelte/elements'

export const buttonVariants = variants({
  base: [
    'inline-flex max-w-full shrink-0 items-center justify-center gap-2 rounded-lg border border-transparent',
    'text-center font-semibold wrap-anywhere break-keep select-none',
    'transition-[color,background-color,border-color,opacity,scale]',
    'motion-safe:active:scale-97 motion-reduce:active:opacity-80',
    'disabled:pointer-events-none disabled:opacity-40 disabled:shadow-none',
    'aria-disabled:pointer-events-none aria-disabled:opacity-40',
  ],
  variants: {
    variant: {
      primary: [
        'bg-live text-primary-foreground shadow-sm hover:brightness-90',
        'disabled:bg-muted-foreground aria-disabled:bg-muted-foreground',
      ],
      secondary: 'border-input bg-background shadow-sm hover:bg-accent',
      ghost: 'bg-transparent hover:bg-accent',
      destructive: 'bg-transparent text-destructive hover:bg-destructive-soft',
    },
    size: {
      default: 'min-h-9 px-3 py-1 pointer-coarse:min-h-11',
      sm: 'min-h-8 rounded-md px-2 py-0.5 text-sm pointer-coarse:min-h-10 pointer-coarse:min-w-10',
      icon: 'size-9 p-0 pointer-coarse:size-11',
      'icon-sm': 'size-8 rounded-md p-0 pointer-coarse:size-10',
    },
  },
  defaultVariants: {
    variant: 'primary',
    size: 'default',
  },
})

type ButtonVariantProps = VariantProps<typeof buttonVariants>

export type ButtonVariant = NonNullable<ButtonVariantProps['variant']>

export type ButtonSize = NonNullable<ButtonVariantProps['size']>

export type ButtonProps = WithElementRef<HTMLButtonAttributes> & ButtonVariantProps
