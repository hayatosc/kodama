<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import { getDialogState } from './context.js'
  import type { Attachment } from 'svelte/attachments'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLHeadingElement>> = $props()

  const dialog = getDialogState()
  dialog.labelled = true
  const register: Attachment = () => {
    dialog.labelled = true
    return () => {
      dialog.labelled = false
    }
  }
</script>

<h2
  bind:this={ref}
  id={`${dialog.id}-title`}
  data-slot="dialog-title"
  class={cn('type-lg wrap-anywhere', className)}
  {@attach register}
  {...restProps}
>
  {@render children?.()}
</h2>
