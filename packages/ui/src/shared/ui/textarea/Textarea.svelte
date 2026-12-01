<script lang="ts">
  import { controlDisabled } from '#shared/lib/styles.js'
  import { syncUserInvalid } from '#shared/lib/user-invalid.js'
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import { fieldControlAttributes, getFieldState } from '../field/context.js'
  import type { HTMLTextareaAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    value = $bindable(),
    class: className,
    id,
    'aria-describedby': describedBy,
    'aria-invalid': invalid,
    ...restProps
  }: WithElementRef<HTMLTextareaAttributes, HTMLTextAreaElement> = $props()

  const field = getFieldState()
  const attributes = $derived(
    fieldControlAttributes(field, {
      id,
      'aria-describedby': describedBy,
      'aria-invalid': invalid,
    }),
  )
  const controlled = $derived(attributes['aria-invalid'] !== undefined)

  const textarea = cn(
    'flex field-sizing-content max-h-[10lh] min-h-[3lh] w-full min-w-0 resize-y',
    'rounded-lg border border-input bg-background px-3 py-2 text-base',
    'placeholder:text-muted-foreground invalid:border-destructive',
    controlDisabled,
  )
</script>

<!--
  A native textarea that grows with its text (form-fields-automatically-fit-contents): at least
  three lines, at most ten, then it scrolls. Its width stays fixed so typing never shifts it
  sideways, and it can still be resized by hand.
-->
<textarea
  bind:this={ref}
  bind:value
  data-slot="textarea"
  {...attributes}
  class={cn(textarea, className)}
  {@attach controlled ? undefined : syncUserInvalid}
  {...restProps}></textarea>
