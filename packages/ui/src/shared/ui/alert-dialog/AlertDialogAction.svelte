<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import { Button, type ButtonProps } from '#shared/ui/button/index.js'
  import { getDialogState } from '../dialog/context.js'

  let {
    ref = $bindable(null),
    variant = 'primary',
    onclick,
    class: className,
    ...restProps
  }: Omit<ButtonProps, 'variant'> & {
    variant?: 'primary' | 'destructive'
  } = $props()

  const dialog = getDialogState()

  function act(event: MouseEvent & { currentTarget: EventTarget & HTMLButtonElement }): void {
    onclick?.(event)
    if (!event.defaultPrevented) dialog.open = false
  }
</script>

<Button
  bind:ref
  data-slot="alert-dialog-action"
  variant="primary"
  class={cn(variant === 'destructive' && 'bg-destructive text-background', className)}
  onclick={act}
  {...restProps}
/>
