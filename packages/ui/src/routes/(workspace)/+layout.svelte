<script lang="ts">
  import { page } from '$app/state'
  import { SettingsDialog } from '#pages/settings/index.js'
  import { WorkspacePage } from '#pages/workspace/index.js'
  import { decodeAgentId } from '#shared/lib/agent-id-url.js'
  import type { LayoutProps } from './$types'

  let { children }: LayoutProps = $props()

  let workspace: WorkspacePage | undefined = $state()
  let workspaceSaves = $state(0)
  const routeAgentId = $derived(
    page.params.id === undefined ? undefined : decodeAgentId(page.params.id),
  )
</script>

<svelte:head>
  <title>Kodama</title>
</svelte:head>

<WorkspacePage
  bind:this={workspace}
  {routeAgentId}
  initialRegistry={page.data.registry}
  initial={page.data.initial}
  onsettingssaved={() => workspaceSaves++}
/>
<SettingsDialog
  observedAgents={workspace?.observedAgents()}
  {workspaceSaves}
  onregistrychange={() => workspace?.registryChanged()}
  onconfigchange={(id) => workspace?.configChanged(id)}
  oncredentialchange={() => workspace?.credentialsChanged()}
/>
{@render children()}
