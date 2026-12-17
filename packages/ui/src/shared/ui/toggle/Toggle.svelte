<script lang="ts">
  import { type WithElementRef } from '#shared/lib/utils.js'
  import { toggleVariants, type ToggleSize, type ToggleVariant } from './variants.js'
  import type { HTMLButtonAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    pressed = $bindable(false),
    variant = 'plain',
    size = 'default',
    class: className,
    onclick,
    children,
    ...restProps
  }: WithElementRef<Omit<HTMLButtonAttributes, 'type' | 'aria-pressed'>, HTMLButtonElement> & {
    pressed?: boolean
    variant?: ToggleVariant
    size?: ToggleSize
  } = $props()

  function toggle(event: MouseEvent & { currentTarget: EventTarget & HTMLButtonElement }): void {
    pressed = !pressed
    onclick?.(event)
  }
</script>

<button
  bind:this={ref}
  type="button"
  data-slot="toggle"
  aria-pressed={pressed}
  class={toggleVariants({ variant, size, class: className })}
  onclick={toggle}
  {...restProps}
>
  {@render children?.()}
</button>
