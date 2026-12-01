<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import type { HTMLProgressAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    label = '読み込み中',
    ...restProps
  }: WithElementRef<Omit<HTMLProgressAttributes, 'value' | 'max'>, HTMLProgressElement> & {
    /** What is loading, read by screen readers; the default is 読み込み中 (Loading). */
    label?: string
  } = $props()
</script>

<!--
  An indeterminate <progress> drawn as a ring, so screen readers announce a busy progress bar with
  its label. Size, thickness, and color use standard utilities (`size-*`, `border-*`, `text-*`).
  Under a reduced-motion request it turns slowly instead of stopping; forced colors mode keeps it.
-->
<progress
  bind:this={ref}
  data-slot="spinner"
  aria-label={label}
  class={cn(
    'size-4 shrink-0 animate-spinner appearance-none rounded-full border-2 border-current/20 border-t-current bg-transparent',
    'motion-reduce:animation-duration-6000',
    'webkit-progress-bar:hidden moz-progress-bar:hidden',
    'forced-colors:border-canvas forced-colors:border-t-canvas-text',
    className,
  )}
  {...restProps}
></progress>
