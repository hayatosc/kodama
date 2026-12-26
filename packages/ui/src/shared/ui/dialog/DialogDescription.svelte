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
  }: WithElementRef<HTMLAttributes<HTMLParagraphElement>> = $props()

  const dialog = getDialogState()
  dialog.described = true
  const register: Attachment = () => {
    dialog.described = true
    return () => {
      dialog.described = false
    }
  }
</script>

<p
  bind:this={ref}
  id={`${dialog.id}-description`}
  data-slot="dialog-description"
  class={cn('text-base wrap-anywhere text-muted-foreground', className)}
  {@attach register}
  {...restProps}
>
  {@render children?.()}
</p>
