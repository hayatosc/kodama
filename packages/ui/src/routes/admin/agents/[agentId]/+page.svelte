<script lang="ts">
  import { AgentAdminPage } from '#pages/admin/index.js'
  import type { PageProps } from './$types'

  let { params }: PageProps = $props()
</script>

<svelte:head>
  <title>エージェントの管理 · Kodama</title>
</svelte:head>

<AgentAdminPage agentId={params.agentId} />
