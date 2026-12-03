<script lang="ts">
  import { AgentAdminPage } from '#pages/admin/index.js'
  import type { PageProps } from './$types'

  let { params }: PageProps = $props()
</script>

<svelte:head>
  <title>エージェントの管理 · Kodama</title>
</svelte:head>

<!-- A page per agent, so no draft of one agent's settings or name can reach another. -->
{#key params.agentId}
  <AgentAdminPage agentId={params.agentId} />
{/key}
