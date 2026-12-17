<script lang="ts">
  import { Button, type ButtonProps } from '#shared/ui/button/index.js'
  import { getDialogState } from './context.js'

  let { ref = $bindable(null), variant = 'secondary', ...restProps }: ButtonProps = $props()

  const dialog = getDialogState()
</script>

<Button
  bind:ref
  data-slot="dialog-trigger"
  {variant}
  command="show-modal"
  commandfor={dialog.id}
  {...restProps}
/>
