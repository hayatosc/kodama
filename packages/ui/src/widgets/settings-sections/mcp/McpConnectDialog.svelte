<script lang="ts">
  import { held } from '#shared/lib/last-value.svelte.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import McpConnectFlow from './McpConnectFlow.svelte'
  import type { ComponentProps } from 'svelte'

  let { open = $bindable(false), ...props }: ComponentProps<typeof McpConnectFlow> = $props()

  const opening = held(() => (open ? {} : undefined), {})
</script>

<Dialog.Root bind:open>
  {#key opening.current}
    <McpConnectFlow bind:open {...props} />
  {/key}
</Dialog.Root>
