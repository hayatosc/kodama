<script lang="ts">
  import { SettingsDialog } from '#pages/settings/index.js'
  import { WorkspacePage } from '#pages/workspace/index.js'

  let workspaceSaves = $state(0)
  let credentialChanges = $state(0)
</script>

<svelte:head>
  <title>Kodama</title>
</svelte:head>

<WorkspacePage {credentialChanges} onsettingssaved={() => workspaceSaves++} />
<SettingsDialog {workspaceSaves} oncredentialchange={() => credentialChanges++} />
