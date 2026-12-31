<script lang="ts">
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
      .join('、'),
  )
</script>

<ServiceCard name={entry?.name ?? provider} {provider} {onopen}>
  {#snippet status()}
    {#if !readable}
      <span class="text-xs text-muted-foreground">未確認</span>
    {:else if credential}
      <CredentialStatus status={credential.status} />
    {/if}
    {#if isDefault}
      <span class="text-xs text-muted-foreground">初期モデル</span>
    {/if}
  {/snippet}
  {#if methods}<p class="text-xs text-muted-foreground">{methods}</p>{/if}
</ServiceCard>
