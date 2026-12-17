<script lang="ts">
  import { controlDisabled } from '#shared/lib/styles.js'
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import { fieldControlAttributes, getFieldState } from '../field/context.js'
  import type { HTMLInputAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    checked = $bindable(false),
    class: className,
    id,
    'aria-describedby': describedBy,
    'aria-invalid': invalid,
    ...restProps
  }: WithElementRef<Omit<HTMLInputAttributes, 'type' | 'role'>, HTMLInputElement> = $props()

  const nativeSwitch = { switch: true }

  const field = getFieldState()
  const attributes = $derived(
    fieldControlAttributes(field, {
      id,
      'aria-describedby': describedBy,
      'aria-invalid': invalid,
    }),
  )

  const track = cn(
    'peer absolute inset-0 m-0 size-full appearance-none rounded-full border border-transparent',
    'bg-input transition-colors duration-150 checked:bg-primary',
    controlDisabled,
  )

  const knob = cn(
    'pointer-events-none absolute top-0.5 left-0.5 size-4 rounded-full border border-transparent bg-background shadow-sm',
    'peer-checked:translate-x-4 peer-checked:bg-primary-foreground peer-disabled:opacity-40',
    'motion-safe:transition-[translate,background-color] motion-safe:duration-150',
  )
</script>

<span data-slot="switch" class={cn('relative z-1 inline-flex h-5 w-9 shrink-0', className)}>
  <input
    bind:this={ref}
    bind:checked
    type="checkbox"
    role="switch"
    {...attributes}
    class={track}
    {...nativeSwitch}
    {...restProps}
  />
  <span aria-hidden="true" class={knob}></span>
</span>
