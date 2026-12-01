<script lang="ts">
  import { variants, type WithElementRef } from '#shared/lib/utils.js'
  import { setFieldState } from './context.js'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    ref = $bindable(null),
    class: className,
    orientation = 'vertical',
    invalid = false,
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLDivElement>> & {
    /** `vertical` stacks the label above the control; `horizontal` puts a checkbox or switch first. */
    orientation?: 'vertical' | 'horizontal'
    /** Marks the control invalid, for errors found outside the browser's own validation. */
    invalid?: boolean
  } = $props()

  const id = $props.id()
  let described = $state(false)
  let erred = $state(false)

  setFieldState({
    id,
    get invalid() {
      return invalid
    },
    get described() {
      return described
    },
    set described(next) {
      described = next
    },
    get erred() {
      return erred
    },
    set erred(next) {
      erred = next
    },
  })

  const fieldVariants = variants({
    base: 'group/field flex gap-1.5',
    variants: {
      orientation: {
        vertical: 'flex-col',
        horizontal: 'relative min-h-11 items-center gap-3',
      },
    },
    defaultVariants: {
      orientation: 'vertical',
    },
  })
</script>

<!--
  One control with its label, description, and error. The label sits right above the control,
  closer than fields sit to each other (forms guide, proximity). In a horizontal field the
  label's hit area covers the whole 44px row, so a click anywhere in it toggles the control
  (checkbox guide); the control itself sits above that area and takes its own clicks.
-->
<div
  bind:this={ref}
  data-slot="field"
  data-orientation={orientation}
  data-invalid={invalid || undefined}
  class={fieldVariants({ orientation, class: className })}
  {...restProps}
>
  {@render children?.()}
</div>
