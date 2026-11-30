<script lang="ts">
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

  /** The filled share of the track, which WebKit cannot read from the input itself. */
  const progress = $derived(max > min ? ((value - min) / (max - min)) * 100 : 0)
</script>

<!--
  A native range input with the design's track and thumb (slider guide): the browser keeps the
  keyboard, pointer, and touch handling. The fill is passed as --slider-progress, since typed
  attr() is not in every browser. Show the value in text beside it, and set aria-valuetext when
  the number needs a unit. The track is 4px and fills with primary up to the thumb, a 16px thumb
  with a primary ring; the 24px box (40px on touch screens) is the interaction area. Forced colors
  mode removes the gradient fill, so the track is drawn in the text color there.
-->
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
    'm-0 h-6 w-full appearance-none bg-transparent p-0 disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:h-10',
    'webkit-track:h-1 webkit-track:rounded-full webkit-track:[background:linear-gradient(to_right,var(--primary)_var(--slider-progress,50%),var(--input)_var(--slider-progress,50%))]',
    'rtl:webkit-track:[background:linear-gradient(to_left,var(--primary)_var(--slider-progress,50%),var(--input)_var(--slider-progress,50%))]',
    'forced-colors:webkit-track:[background:CanvasText]',
    'webkit-thumb:-mt-1.5 webkit-thumb:size-4 webkit-thumb:appearance-none webkit-thumb:rounded-full webkit-thumb:border-2 webkit-thumb:border-primary webkit-thumb:bg-background webkit-thumb:shadow-sm',
    'moz-track:h-1 moz-track:rounded-full moz-track:bg-input forced-colors:moz-track:bg-[CanvasText]',
    'moz-progress:h-1 moz-progress:rounded-full moz-progress:bg-primary',
    'moz-thumb:box-border moz-thumb:size-4 moz-thumb:rounded-full moz-thumb:border-2 moz-thumb:border-primary moz-thumb:bg-background moz-thumb:shadow-sm',
    className,
  )}
  {...restProps}
/>
