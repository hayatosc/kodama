<script lang="ts">
  import { SettingsDialog } from '#pages/settings/index.js'
  import { WorkspacePage } from '#pages/workspace/index.js'

  let workspace: WorkspacePage | undefined = $state()
  let workspaceSaves = $state(0)
  let credentialChanges = $state(0)
</script>

<svelte:head>
  <title>Kodama</title>
</svelte:head>

<WorkspacePage bind:this={workspace} {credentialChanges} onsettingssaved={() => workspaceSaves++} />
<SettingsDialog
  observedAgents={workspace?.observedAgents()}
  {workspaceSaves}
  onregistrychange={() => workspace?.registryChanged()}
  onconfigchange={(id) => workspace?.configChanged(id)}
  oncredentialchange={() => credentialChanges++}
/>
