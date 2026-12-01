<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import { Button, type ButtonProps } from '#shared/ui/button/index.js'

  let {
    ref = $bindable(null),
    variant = 'ghost',
    size = 'icon-sm',
    class: className,
    ...restProps
  }: ButtonProps = $props()
</script>

<!-- A button inside the group, such as clear or send; an icon-only one needs an aria-label. -->
<Button
  bind:ref
  data-slot="input-group-button"
  {variant}
  {size}
  class={cn('size-7 rounded-sm', className)}
  {...restProps}
/>
