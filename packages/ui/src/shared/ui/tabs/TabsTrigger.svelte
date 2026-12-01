<script lang="ts">
  import { Tabs as TabsPrimitive } from 'bits-ui'
  import { cn } from '#shared/lib/utils.js'

  let {
    ref = $bindable(null),
    class: className,
    ...restProps
  }: TabsPrimitive.TriggerProps = $props()

  const trigger = cn(
    'relative inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-sm font-semibold whitespace-nowrap',
    'text-muted-foreground transition-colors hover:text-foreground',
    'data-[state=active]:bg-muted data-[state=active]:text-foreground',
    'after:pointer-events-none after:absolute after:inset-0 after:rounded-md',
    'data-[state=active]:after:border data-[state=active]:after:border-input',
    'data-disabled:pointer-events-none data-disabled:opacity-40',
  )
</script>

<!--
  design/components/Tabs: the selected tab sits on muted; the others are muted text.
  Color alone may not mark the selected tab (tabs guide, WCAG 1.4.1), and forced colors mode
  removes backgrounds, so the selected tab also gets a border, drawn on a pseudo-element so the
  tab keeps its size.
-->
<TabsPrimitive.Trigger
  bind:ref
  data-slot="tabs-trigger"
  class={cn(trigger, className)}
  {...restProps}
/>
