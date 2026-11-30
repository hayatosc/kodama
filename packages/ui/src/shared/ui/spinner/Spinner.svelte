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
  An indeterminate <progress> drawn as a ring (spinner guide), so screen readers announce a busy
  progress bar with its label. It takes the text color; set its size with --spinner-size. The
  primary arc is a conic gradient hollowed out by background-clip: border-area, or by a mask where
  that is missing. Under a reduced-motion request it turns slowly instead of stopping, so the work
  still reads as ongoing; forced colors mode keeps it, in system colors.
-->
<progress
  bind:this={ref}
  data-slot="spinner"
  aria-label={label}
  class={cn('shrink-0 animate-spinner appearance-none rounded-full', className)}
  {...restProps}
></progress>
