<script lang="ts">
  import { wireHint } from '#shared/lib/hint.js'
  import { loadInterestForPolyfill } from '#shared/lib/polyfills.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button, type ButtonProps } from '#shared/ui/button/index.js'
  import { getTooltipState } from './context.js'
  import type { Attachment } from 'svelte/attachments'

  let {
    ref = $bindable(null),
    variant = 'secondary',
    class: className,
    ...restProps
  }: ButtonProps = $props()

  const tooltip = getTooltipState()

  const register: Attachment<HTMLButtonElement> = (element) => {
    tooltip.trigger = element
    const hint = document.getElementById(tooltip.id)
    if (hint) wireHint(element, hint)
    loadInterestForPolyfill().catch(() => undefined)
    return () => {
      tooltip.trigger = null
    }
  }
</script>

<Button
  bind:ref
  data-slot="tooltip-trigger"
  {variant}
  interestfor={tooltip.id}
  class={cn(className)}
  {@attach register}
  {...restProps}
/>
