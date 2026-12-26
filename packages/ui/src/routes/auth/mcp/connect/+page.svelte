<script lang="ts">
  import { page } from '$app/state'
  import McpConnectPage from '#pages/settings/ui/McpConnectPage.svelte'
</script>

<svelte:head>
  <title>MCP サーバー接続 | Kodama</title>
</svelte:head>

{#key page.url.search}
  <McpConnectPage />
{/key}
