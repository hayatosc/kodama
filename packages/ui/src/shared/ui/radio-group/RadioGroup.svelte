<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import { setRadioGroupState } from './context.js'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    value = $bindable(),
    name,
    disabled = false,
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLDivElement>> & {
    value?: string
    name?: string
    disabled?: boolean
  } = $props()

  const id = $props.id()

  setRadioGroupState({
    get name() {
      return name ?? `radio-${id}`
    },
    get value() {
      return value
    },
    set value(next) {
      value = next
    },
    get disabled() {
      return disabled
    },
  })
</script>

<div
  bind:this={ref}
  role="radiogroup"
  data-slot="radio-group"
  class={cn('flex flex-col', className)}
  {...restProps}
>
  {@render children?.()}
</div>
