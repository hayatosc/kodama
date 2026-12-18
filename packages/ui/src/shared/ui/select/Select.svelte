<script lang="ts">
  import ChevronDownIcon from '@lucide/svelte/icons/chevron-down'
  import { controlDisabled } from '#shared/lib/styles.js'
  import { syncUserInvalid } from '#shared/lib/user-invalid.js'
  import { cn, variants, type WithElementRef } from '#shared/lib/utils.js'
  import { fieldControlAttributes, getFieldState } from '../field/context.js'
  import type { HTMLSelectAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    value = $bindable(),
    size = 'default',
    class: className,
    id,
    'aria-describedby': describedBy,
    'aria-invalid': invalid,
    children,
    ...restProps
  }: WithElementRef<Omit<HTMLSelectAttributes, 'size' | 'multiple'>, HTMLSelectElement> & {
    size?: 'default' | 'sm'
  } = $props()

  const field = getFieldState()
  const attributes = $derived(
    fieldControlAttributes(field, {
      id,
      'aria-describedby': describedBy,
      'aria-invalid': invalid,
    }),
  )
  const controlled = $derived(attributes['aria-invalid'] !== undefined)

  const picker = cn(
    'picker:my-1 picker:max-h-64 picker:rounded-xl picker:border picker:bg-popover picker:p-1 picker:shadow-lg',
    'picker:opacity-0 picker:transition-[opacity,display,overlay] picker:transition-discrete picker:duration-150',
    'open:picker:opacity-100 starting:open:picker:opacity-0',
  )

  const selectVariants = variants({
    base: [
      'peer col-start-1 row-start-1 inline-flex w-full items-center justify-between gap-2',
      'border border-input bg-background text-base md:text-sm pointer-coarse:h-12',
      'invalid:border-destructive base-select:select-base',
      controlDisabled,
      picker,
    ],
    variants: {
      size: {
        default: 'h-9 min-w-[min(100%,14rem)] rounded-lg px-2.5 base-select:pe-9',
        sm: 'h-7 min-w-max rounded-md px-2 hover:bg-accent base-select:pe-8',
      },
    },
    defaultVariants: {
      size: 'default',
    },
  })

  const chevronVariants = variants({
    base: [
      'pointer-events-none col-start-1 row-start-1 hidden size-4 self-center justify-self-end text-muted-foreground',
      'peer-open:rotate-180 peer-disabled:opacity-40 motion-safe:transition-transform motion-safe:duration-150 base-select:block',
    ],
    variants: {
      size: {
        default: 'me-2.5',
        sm: 'me-2',
      },
    },
    defaultVariants: {
      size: 'default',
    },
  })
</script>

<span class={cn('relative inline-grid max-w-full min-w-0 grid-cols-1', className)}>
  <select
    bind:this={ref}
    bind:value
    data-slot="select"
    data-size={size}
    {...attributes}
    class={selectVariants({ size })}
    {@attach controlled ? undefined : syncUserInvalid}
    {...restProps}
  >
    {@render children?.()}
  </select>
  <ChevronDownIcon aria-hidden="true" strokeWidth={1.75} class={chevronVariants({ size })} />
</span>
