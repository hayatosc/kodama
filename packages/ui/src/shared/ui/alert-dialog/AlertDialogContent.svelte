<script lang="ts">
  import DialogContent from '../dialog/DialogContent.svelte'
  import type { ComponentProps } from 'svelte'

  let {
    ref = $bindable(null),
    ...restProps
  }: Omit<
    ComponentProps<typeof DialogContent>,
    'showCloseButton' | 'closeLabel' | 'role'
  > = $props()
</script>

<DialogContent bind:ref role="alertdialog" showCloseButton={false} {...restProps} />
