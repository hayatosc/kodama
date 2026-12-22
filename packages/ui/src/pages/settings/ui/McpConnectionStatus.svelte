<script lang="ts">
  import { Badge } from '#shared/ui/badge/index.js'
  import type { McpServerSummary } from '#shared/lib/mcp.js'

  let { status, enabled }: { status?: McpServerSummary['authStatus']; enabled?: boolean } = $props()
</script>

{#if status === 'connected'}
  <Badge variant="live">接続済み</Badge>
{:else if status === 'needs_reauth'}
  <Badge variant="destructive">要再認証</Badge>
{:else if status === 'unconnected'}
  <Badge variant="neutral">未接続</Badge>
{:else}
  <Badge variant="running">状態不明</Badge>
{/if}
{#if enabled === false}
  <Badge variant="neutral">無効</Badge>
{/if}
