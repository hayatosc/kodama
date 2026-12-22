<script lang="ts">
  import { Badge } from '#shared/ui/badge/index.js'
  import McpConnectionStatus from './McpConnectionStatus.svelte'
  import McpServerIcon from './McpServerIcon.svelte'
  import type { McpServer, McpServerSummary } from '#shared/lib/mcp.js'

  let { server, status }: { server: McpServer; status: McpServerSummary['authStatus'] } = $props()
</script>

<div class="flex min-w-0 items-center gap-3.5">
  <McpServerIcon
    name={server.name}
    endpoint={server.endpoint}
    iconDataUrl={server.iconDataUrl}
    size="lg"
    decorative
  />
  <div class="flex min-w-0 flex-col gap-1">
    <div class="flex flex-wrap items-center gap-2">
      <h2 class="type-xl min-w-0 font-semibold wrap-anywhere">{server.name}</h2>
      <McpConnectionStatus {status} enabled={server.enabled} />
      {#if server.stale}
        <Badge variant="running">再取得が必要</Badge>
      {/if}
    </div>
    <p class="mono-xs break-all text-muted-foreground">{server.endpoint}</p>
  </div>
</div>
