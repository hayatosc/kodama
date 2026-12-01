<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import { fieldControlAttributes, getFieldState } from '../field/context.js'
  import type { HTMLProgressAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    id,
    'aria-describedby': describedBy,
    ...restProps
  }: WithElementRef<HTMLProgressAttributes, HTMLProgressElement> = $props()

  const field = getFieldState()
  const attributes = $derived(
    fieldControlAttributes(field, { id, 'aria-describedby': describedBy }),
  )

  const bar = cn(
    'webkit-progress-bar:bg-transparent',
    'webkit-progress-value:rounded-full webkit-progress-value:bg-current webkit-progress-value:transition-[inline-size] webkit-progress-value:duration-300 forced-colors:webkit-progress-value:bg-canvas-text',
    'moz-progress-bar:rounded-full moz-progress-bar:bg-current forced-colors:moz-progress-bar:bg-canvas-text',
  )

  const indeterminate = cn(
    'indeterminate:webkit-progress-value:animate-progress indeterminate:moz-progress-bar:animate-progress',
    'rtl:indeterminate:webkit-progress-value:direction-reverse rtl:indeterminate:moz-progress-bar:direction-reverse',
    'motion-reduce:indeterminate:webkit-progress-value:animation-duration-10000 motion-reduce:indeterminate:moz-progress-bar:animation-duration-10000',
  )
</script>

<!--
  A native <progress> (progress guide): screen readers announce it as a progress bar with its
  value. Without `value` it is indeterminate. Name it with a label (a Field links one) and never
  move focus to it. A 6px track in muted with a primary fill; the indeterminate fill exists only
  through its animation, which slows down rather than stops under a reduced-motion request.
-->
<progress
  bind:this={ref}
  data-slot="progress"
  {...attributes}
  class={cn(
    '@container h-1.5 w-full appearance-none overflow-clip rounded-full bg-muted text-primary',
    'forced-colors:border forced-colors:border-canvas-text',
    bar,
    indeterminate,
    className,
  )}
  {...restProps}
></progress>
