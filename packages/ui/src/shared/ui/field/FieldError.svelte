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
    /** What is wrong and how to fix it; nothing shows while it is empty. */
    message?: string
  } = $props()

  const field = getFieldState()
  const shown = $derived(Boolean(message))

  // Linked to the control for as long as it is rendered; while empty it describes nothing.
  if (field) field.erred = true
  const register: Attachment = () => {
    if (!field) return
    field.erred = true
    return () => {
      field.erred = false
    }
  }
</script>

<!--
  The error under the control (forms guide): always rendered as a polite live region, so a new
  message is announced, with an icon besides the color so the error is not shown by color alone.
  While empty it takes no room: the negative margin cancels the field's gap.
-->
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
