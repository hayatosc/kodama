<script lang="ts">
  import { variants } from '#shared/lib/utils.js'
  import DialogContent from '../dialog/DialogContent.svelte'
  import type { ComponentProps } from 'svelte'

  type Side = 'right' | 'left' | 'bottom'

  let {
    ref = $bindable(null),
    side = 'right',
    class: className,
    ...restProps
  }: ComponentProps<typeof DialogContent> & {
    side?: Side
  } = $props()

  const drawerVariants = variants({
    base: [
      'opacity-0 transition-[opacity,display,overlay] transition-discrete duration-150 motion-reduce:duration-100',
      'shown:opacity-100 starting:shown:opacity-0',
      'motion-safe:transition-[opacity,translate,display,overlay] motion-safe:duration-200 motion-safe:shown:translate-0',
    ],
    variants: {
      side: {
        right: [
          'safe-inset my-0 ms-auto me-0 h-full max-h-(--safe-height) w-dialog max-w-[calc(var(--safe-width)-3rem)] border-s',
          'motion-safe:translate-x-full motion-safe:starting:shown:translate-x-full',
        ],
        left: [
          'safe-inset my-0 ms-0 me-auto h-full max-h-(--safe-height) w-dialog max-w-[calc(var(--safe-width)-3rem)] border-e',
          'motion-safe:-translate-x-full motion-safe:starting:shown:-translate-x-full',
        ],
        bottom: [
          'mx-0 mt-auto mb-0 max-h-[calc(100dvh-max(3rem,var(--safe-top)))] w-full rounded-t-xl border-t pb-safe',
          'motion-safe:translate-y-full motion-safe:starting:shown:translate-y-full',
        ],
      },
    },
    defaultVariants: {
      side: 'right',
    },
  })
</script>

<DialogContent
  bind:ref
  presentation="drawer"
  data-side={side}
  class={drawerVariants({ side, class: className })}
  {...restProps}
/>
