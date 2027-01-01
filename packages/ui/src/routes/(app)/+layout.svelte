<script lang="ts">
  import { page } from '$app/state'
  import { AppShell } from '#pages/app-shell/index.js'
  import { SettingsDialog } from '#pages/settings/index.js'
  import { decodeAgentId } from '#shared/lib/agent-id-url.js'
  import type { LayoutProps } from '../(app)/$types.ts'

  let { children, data }: LayoutProps = $props()

  let workspace: AppShell | undefined = $state()
  let workspaceSaves = $state(0)
  const routeAgentId = $derived(
    page.params.id === undefined ? undefined : decodeAgentId(page.params.id),
  )
  const routeWorkspaceId = $derived(
    page.params.workspaceId === undefined ? undefined : page.params.workspaceId,
  )
</script>

<svelte:head>
  <title>Kodama</title>
</svelte:head>

<AppShell
  bind:this={workspace}
  {routeAgentId}
  {routeWorkspaceId}
  initial={data.initial}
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
