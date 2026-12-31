<script lang="ts">
  import { Tabs as TabsPrimitive } from 'bits-ui'
  import { cn } from '#shared/lib/utils.js'

  let {
    ref = $bindable(null),
    class: className,
    ...restProps
  }: TabsPrimitive.TriggerProps = $props()

  const trigger = cn(
    'relative inline-flex h-8 min-w-fit flex-1 items-center justify-center gap-1.5 rounded-md px-1.5 text-sm font-semibold whitespace-nowrap',
    'text-muted-foreground transition-colors hover:text-foreground',
    'data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm',
    'forced-colors:data-[state=active]:outline pointer-coarse:h-10',
    'data-disabled:pointer-events-none data-disabled:opacity-40',
  )
</script>

<TabsPrimitive.Trigger
  bind:ref
  data-slot="tabs-trigger"
  class={cn(trigger, className)}
  {...restProps}
/>
