<script lang="ts">
  import { Badge } from '#shared/ui/badge/index.js'
  import { CREDENTIAL_STATUS_WORDS } from '../model/admin.js'

  let { status }: { status: keyof typeof CREDENTIAL_STATUS_WORDS } = $props()
</script>

{#if status === 'needs_reauth'}
  <Badge variant="destructive">{CREDENTIAL_STATUS_WORDS[status]}</Badge>
{:else}
  <span class="text-xs text-muted-foreground">{CREDENTIAL_STATUS_WORDS[status]}</span>
{/if}
