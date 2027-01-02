<script lang="ts">
  import { page } from '$app/state'
  import { decodeAgentId } from '#entities/agent/index.js'
  import { AppShell } from '#pages/app-shell/index.js'
  import { SettingsDialog } from '#pages/settings/index.js'
  import type { LayoutProps } from '../(app)/$types.ts'

  let { children, data }: LayoutProps = $props()

  let shell: AppShell | undefined = $state()
  let settingsSaves = $state(0)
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
  bind:this={shell}
  {routeAgentId}
  {routeWorkspaceId}
  initial={data.initial}
  onsettingssaved={() => settingsSaves++}
/>
<SettingsDialog
  observedAgents={shell?.observedAgents()}
  {settingsSaves}
  onregistrychange={() => shell?.registryChanged()}
  onconfigchange={(id) => shell?.configChanged(id)}
  oncredentialchange={() => shell?.credentialsChanged()}
/>
{@render children()}
