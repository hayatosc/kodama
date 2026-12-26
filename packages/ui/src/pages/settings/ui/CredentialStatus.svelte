<script lang="ts">
  import { Badge } from '#shared/ui/badge/index.js'
  import { CREDENTIAL_STATUS_WORDS } from '../model/admin.js'

  let { status }: { status: keyof typeof CREDENTIAL_STATUS_WORDS } = $props()
</script>

<Badge
  variant={status === 'active' ? 'live' : status === 'needs_reauth' ? 'destructive' : 'neutral'}
>
  {CREDENTIAL_STATUS_WORDS[status]}
</Badge>
