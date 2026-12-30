<script lang="ts">
  import { Button } from '#shared/ui/button/index.js'

  let {
    sent,
    oncancel,
  }: {
    /** The share of the attached files that has been uploaded, from 0 to 1. */
    sent?: number | undefined
    oncancel?: (() => void) | undefined
  } = $props()
</script>

<div class="flex items-center gap-1 px-1 text-xs text-muted-foreground tabular-nums">
  <p role="status">{sent === undefined ? '送信中' : 'アップロード中'}</p>
  {#if sent !== undefined}
    <span aria-hidden="true">{Math.floor(sent * 100)}%</span>
    {#if oncancel}
      <Button variant="ghost" size="sm" class="rounded-full" onclick={oncancel}>やめる</Button>
    {/if}
  {/if}
</div>
