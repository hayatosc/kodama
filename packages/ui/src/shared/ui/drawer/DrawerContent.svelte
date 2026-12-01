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
    /** The edge the drawer slides in from. */
    side?: Side
  } = $props()

  const drawerVariants = variants({
    base: [
      'max-w-none rounded-none',
      'motion-safe:scale-100 motion-safe:starting:open:not-data-closing:scale-100',
      'motion-safe:transition-[opacity,translate,display,overlay] motion-safe:duration-200 motion-safe:open:not-data-closing:translate-0',
    ],
    variants: {
      side: {
        right: [
          'my-0 ms-auto me-0 h-full max-h-full w-dialog max-w-[calc(100%-3rem)] border-0 border-s',
          'motion-safe:translate-x-full motion-safe:starting:open:not-data-closing:translate-x-full',
        ],
        left: [
          'my-0 ms-0 me-auto h-full max-h-full w-dialog max-w-[calc(100%-3rem)] border-0 border-e',
          'motion-safe:-translate-x-full motion-safe:starting:open:not-data-closing:-translate-x-full',
        ],
        bottom: [
          'mx-0 mt-auto mb-0 max-h-[calc(100%-3rem)] w-full rounded-t-xl border-0 border-t pb-[max(24px,env(safe-area-inset-bottom))]',
          'motion-safe:translate-y-full motion-safe:starting:open:not-data-closing:translate-y-full',
        ],
      },
    },
    defaultVariants: {
      side: 'right',
    },
  })
</script>

<!--
  The same native modal as Dialog, pinned to an edge of the viewport: the browser still makes
  the page inert, traps and returns focus, and closes it on Esc and the backdrop. It slides in
  from its side and back out only without a reduced-motion request; otherwise it fades like any
  dialog. The scale of a centered dialog does not apply.
-->
<DialogContent
  bind:ref
  data-side={side}
  class={drawerVariants({ side, class: className })}
  {...restProps}
/>
