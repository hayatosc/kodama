<script lang="ts">
  import { Badge } from '#shared/ui/badge/index.js'
  import type { McpServerSummary } from '#shared/lib/mcp.js'

  let { status }: { status?: McpServerSummary['authStatus'] } = $props()
</script>

{#if status === 'needs_reauth'}
  <Badge variant="destructive">再ログインが必要</Badge>
{:else}
  <span class="text-xs text-muted-foreground">
    {status === 'connected' ? '接続済み' : status === 'unconnected' ? '未接続' : '状態不明'}
  </span>
{/if}
