<script lang="ts">
  import { controlDisabled } from '#shared/lib/styles.js'
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import { fieldControlAttributes, getFieldState } from '../field/context.js'
  import type { HTMLInputAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    value = $bindable(50),
    min = 0,
    max = 100,
    step = 1,
    class: className,
    id,
    'aria-describedby': describedBy,
    ...restProps
  }: WithElementRef<
    Omit<HTMLInputAttributes, 'type' | 'value' | 'min' | 'max' | 'step'>,
    HTMLInputElement
  > & {
    value?: number
    min?: number
    max?: number
    step?: number
  } = $props()

  const field = getFieldState()
  const attributes = $derived(
    fieldControlAttributes(field, { id, 'aria-describedby': describedBy }),
  )

  const progress = $derived(max > min ? ((value - min) / (max - min)) * 100 : 0)

  const track = cn(
    'webkit-track:h-1 webkit-track:rounded-full webkit-track:slider-fill forced-colors:webkit-track:bg-canvas-text forced-colors:webkit-track:bg-none',
    'moz-track:h-1 moz-track:rounded-full moz-track:bg-input forced-colors:moz-track:bg-canvas-text',
    'moz-progress:h-1 moz-progress:rounded-full moz-progress:bg-primary',
  )

  const thumb = cn(
    'webkit-thumb:-mt-1.5 webkit-thumb:size-4 webkit-thumb:appearance-none webkit-thumb:rounded-full webkit-thumb:border-2 webkit-thumb:border-primary webkit-thumb:bg-background webkit-thumb:shadow-sm',
    'moz-thumb:box-border moz-thumb:size-4 moz-thumb:rounded-full moz-thumb:border-2 moz-thumb:border-primary moz-thumb:bg-background moz-thumb:shadow-sm',
  )
</script>

<input
  bind:this={ref}
  bind:value
  type="range"
  data-slot="slider"
  {min}
  {max}
  {step}
  {...attributes}
  style={`--slider-progress: ${progress}%`}
  class={cn(
    'm-0 h-6 w-full appearance-none bg-transparent p-0 pointer-coarse:h-10',
    controlDisabled,
    track,
    thumb,
    className,
  )}
  {...restProps}
/>
