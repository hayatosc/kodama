<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import { getFieldState } from './context.js'
  import type { Attachment } from 'svelte/attachments'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLParagraphElement>> = $props()

  const field = getFieldState()
  if (field) field.described = true
  const register: Attachment = () => {
    if (!field) return
    field.described = true
    return () => {
      field.described = false
    }
  }
</script>

<!-- Help text, linked to the control with aria-describedby. Put format rules here, not in a placeholder. -->
<p
  bind:this={ref}
  id={field ? `${field.id}-description` : undefined}
  data-slot="field-description"
  class={cn('text-xs leading-4 text-muted-foreground', className)}
  {@attach register}
  {...restProps}
>
  {@render children?.()}
</p>
