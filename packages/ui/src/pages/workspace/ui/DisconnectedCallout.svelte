<script lang="ts">
  import Unplug from '@lucide/svelte/icons/unplug'
  import * as Callout from '#shared/ui/callout/index.js'
</script>

<Callout.Root>
  <Unplug aria-hidden="true" />
  <Callout.Title>会話の更新が途切れています</Callout.Title>
  <Callout.Description>再接続を待っています。</Callout.Description>
</Callout.Root>
