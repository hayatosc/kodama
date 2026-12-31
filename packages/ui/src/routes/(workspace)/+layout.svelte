<script lang="ts">
  import { page } from '$app/state'
  import { SettingsDialog } from '#pages/settings/index.js'
  import { WorkspacePage } from '#pages/workspace/index.js'
  import { decodeAgentId } from '#shared/lib/agent-id-url.js'
  import type { LayoutProps } from './$types'

  let { children, data }: LayoutProps = $props()

  let workspace: WorkspacePage | undefined = $state()
  let workspaceSaves = $state(0)
  const routeAgentId = $derived(
    page.params.id === undefined ? undefined : decodeAgentId(page.params.id),
  )
  const routeWorkspaceId = $derived(
    page.params.workspaceId === undefined ? undefined : page.params.workspaceId,
  )
</script>

<WorkspacePage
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
  oncreatefirst={workspace?.firstAgentReady() ? () => void workspace?.createFirst() : undefined}
/>
{@render children()}
