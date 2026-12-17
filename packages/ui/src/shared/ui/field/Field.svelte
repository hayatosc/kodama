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
    orientation?: 'vertical' | 'horizontal'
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
