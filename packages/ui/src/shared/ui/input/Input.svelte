<script lang="ts">
  import { controlDisabled } from '#shared/lib/styles.js'
  import { syncUserInvalid } from '#shared/lib/user-invalid.js'
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import { fieldControlAttributes, getFieldState } from '../field/context.js'
  import type { HTMLInputAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    value = $bindable(),
    class: className,
    id,
    'aria-describedby': describedBy,
    'aria-invalid': invalid,
    ...restProps
  }: WithElementRef<Omit<HTMLInputAttributes, 'type'>, HTMLInputElement> & {
    type?: 'text' | 'email' | 'password' | 'search' | 'tel' | 'url' | 'number' | 'date' | 'time'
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

  const input = cn(
    'flex h-9 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-base pointer-coarse:h-12',
    'placeholder:text-muted-foreground',
    'file:-ms-1 file:me-3 file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-semibold',
    'invalid:border-destructive',
    controlDisabled,
  )
</script>

<input
  bind:this={ref}
  bind:value
  data-slot="input"
  {...attributes}
  class={cn(input, className)}
  {@attach controlled ? undefined : syncUserInvalid}
  {...restProps}
/>
