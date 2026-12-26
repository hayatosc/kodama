<script lang="ts">
  import { Badge } from '#shared/ui/badge/index.js'
  import { formatRelativeTime, formatUnread } from '../model/sidebar.js'

  let { unread, at, now }: { unread: number | null; at: string; now: Date } = $props()
</script>

{#if unread === null}
  <span class="shrink-0 text-xs text-muted-foreground" title="未読数不明">
    <span class="sr-only">未読数不明</span><span aria-hidden="true">—</span>
  </span>
{:else if unread > 0}
  <Badge
    class="min-w-5 justify-center self-center rounded-full bg-live px-1.5 text-primary-foreground @max-[14rem]/sidebar:self-start"
  >
    <span class="sr-only">未読</span>{formatUnread(unread)}<span class="sr-only">件</span>
  </Badge>
{:else}
  <time datetime={at} class="shrink-0 text-xs text-muted-foreground">
    {formatRelativeTime(at, now)}
  </time>
{/if}
