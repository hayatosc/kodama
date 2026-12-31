<script lang="ts">
  import { cn, type WithElementRef } from '#shared/lib/utils.js'
  import { setDropdownMenuRadioState } from './context.js'
  import { menuLabel } from './menu.js'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    value = $bindable(''),
    label,
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLDivElement>> & {
    value?: string
    label: string
  } = $props()

  const id = $props.id()

  setDropdownMenuRadioState({
    get value() {
      return value
    },
    set value(next) {
      value = next
    },
  })
</script>

<div
  bind:this={ref}
  role="group"
  aria-labelledby={`${id}-label`}
  data-slot="dropdown-menu-radio-group"
  class={cn('flex flex-col', className)}
  {...restProps}
>
  <div id={`${id}-label`} class={menuLabel}>
    {label}
  </div>
  {@render children?.()}
</div>
