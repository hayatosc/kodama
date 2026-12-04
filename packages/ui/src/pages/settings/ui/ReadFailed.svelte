<script lang="ts">
  import { reasonOf } from '#shared/lib/failure.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'

  let {
    title,
    error,
    onretry,
  }: {
    /** What could not be read, such as 「監査ログを読み込めませんでした」. */
    title: string
    error: unknown
    onretry: () => void
  } = $props()
</script>

<!-- A failed read, kept apart from an empty result so "unreachable" never reads as "nothing". -->
<Callout.Root variant="destructive">
  <Callout.Title>{title}</Callout.Title>
  <Callout.Description>{reasonOf(error)}</Callout.Description>
  <div class="col-start-2 mt-2">
    <Button size="sm" variant="secondary" onclick={onretry}>再読み込み</Button>
  </div>
</Callout.Root>
