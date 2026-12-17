<script lang="ts">
  import CircleAlertIcon from '@lucide/svelte/icons/circle-alert'
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import { getFieldState } from './context.js'
  import type { Attachment } from 'svelte/attachments'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    message,
    ...restProps
  }: WithElementRef<Omit<HTMLAttributes<HTMLParagraphElement>, 'children'>> & {
    message?: string
  } = $props()

  const field = getFieldState()
  const shown = $derived(Boolean(message))

  if (field) field.erred = true
  const register: Attachment = () => {
    if (!field) return
    field.erred = true
    return () => {
      field.erred = false
    }
  }
</script>

<p
  bind:this={ref}
  id={field ? `${field.id}-error` : undefined}
  data-slot="field-error"
  aria-live="polite"
  class={cn('type-xs flex items-start gap-1 text-destructive empty:-mt-1.5', className)}
  {@attach register}
  {...restProps}
>
  {#if shown}<CircleAlertIcon
      class="mt-px size-3.5 shrink-0"
      strokeWidth={1.75}
      aria-hidden="true"
    />{message}{/if}
</p>
