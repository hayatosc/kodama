<script lang="ts">
  import { formatFailureReason } from '#shared/api/failure.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'

  let {
    title,
    error,
    action = '再読み込み',
    onretry,
  }: {
    title: string
    error: unknown
    action?: string
    onretry: () => void
  } = $props()
</script>

<Callout.Root variant="destructive">
  <Callout.Title>{title}</Callout.Title>
  <Callout.Description>{formatFailureReason(error)}</Callout.Description>
  <div class="col-start-2 mt-2">
    <Button size="sm" variant="secondary" onclick={() => onretry()}>{action}</Button>
  </div>
</Callout.Root>
