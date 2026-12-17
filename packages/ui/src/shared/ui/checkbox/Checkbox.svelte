<script lang="ts">
  import CheckIcon from '@lucide/svelte/icons/check'
  import MinusIcon from '@lucide/svelte/icons/minus'
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import { fieldControlAttributes, getFieldState } from '../field/context.js'
  import { choiceControl } from './control.js'
  import type { HTMLInputAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    checked = $bindable(false),
    indeterminate = $bindable(false),
    class: className,
    id,
    'aria-describedby': describedBy,
    'aria-invalid': invalid,
    ...restProps
  }: WithElementRef<Omit<HTMLInputAttributes, 'type'>, HTMLInputElement> = $props()

  const field = getFieldState()
  const attributes = $derived(
    fieldControlAttributes(field, {
      id,
      'aria-describedby': describedBy,
      'aria-invalid': invalid,
    }),
  )

  const mark = cn(
    'pointer-events-none col-start-1 row-start-1 size-2.5 scale-0 text-primary-foreground motion-safe:transition-transform',
  )
</script>

<span
  data-slot="checkbox"
  class={cn(
    'peer relative z-1 inline-grid size-4 shrink-0 place-items-center has-disabled:opacity-40',
    className,
  )}
>
  <input
    bind:this={ref}
    bind:checked
    bind:indeterminate
    type="checkbox"
    {...attributes}
    class={cn(
      'peer col-start-1 row-start-1 rounded-sm',
      choiceControl,
      'indeterminate:border-primary indeterminate:bg-primary',
    )}
    {...restProps}
  />
  <CheckIcon
    aria-hidden="true"
    strokeWidth={3.5}
    class={cn(mark, 'peer-checked:peer-not-indeterminate:scale-100')}
  />
  <MinusIcon aria-hidden="true" strokeWidth={4} class={cn(mark, 'peer-indeterminate:scale-100')} />
</span>
