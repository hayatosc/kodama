<script lang="ts">
  import { Badge } from '#shared/ui/badge/index.js'
  import CredentialStatus from './CredentialStatus.svelte'
  import ServiceCard from './ServiceCard.svelte'
  import type { CredentialMetadata, ProviderCatalogEntry } from '@kodama/agents/protocol'

  let {
    entry,
    provider,
    credential,
    isDefault,
    readable,
    onopen,
  }: {
    entry?: ProviderCatalogEntry
    provider: string
    credential?: CredentialMetadata
    isDefault: boolean
    readable: boolean
    onopen?: () => void
  } = $props()
  const methods = $derived(
    [
      entry?.oauth && (entry.oauth.subscription ? 'サブスクリプション' : 'OAuth'),
      entry?.apiKey && 'API キー',
    ]
      .filter(Boolean)
      .join('・'),
  )
</script>

<ServiceCard name={entry?.name ?? provider} {provider} {onopen}>
  {#snippet status()}
    {#if !readable}
      <Badge>未確認</Badge>
    {:else if credential}
      <CredentialStatus status={credential.status} />
    {:else}
      <Badge>未接続</Badge>
    {/if}
    {#if isDefault}
      <Badge variant="running">初期モデル</Badge>
    {/if}
  {/snippet}
  {#if methods}<p class="text-xs text-muted-foreground">{methods}</p>{/if}
</ServiceCard>
