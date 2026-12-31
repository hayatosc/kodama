<script lang="ts">
  import { formatDayTime } from '#shared/lib/dates.js'
  import { MCP_CREDENTIAL_KIND_WORDS, type McpServerCredential } from '#shared/lib/mcp.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import * as Select from '#shared/ui/select/index.js'

  let {
    credentials,
    preferred,
    attaching,
    onattach,
  }: {
    credentials: readonly McpServerCredential[]
    preferred?: string
    attaching: boolean
    onattach: (credentialId: string) => Promise<void>
  } = $props()

  const active = $derived(credentials.filter((item) => item.status === 'active'))
  let selected = $state('')
  const single = $derived(active.length === 1 ? active[0] : undefined)
  const chosen = $derived(
    single?.credentialId ??
      active.find((item) => item.credentialId === (selected || preferred))?.credentialId ??
      '',
  )
</script>

{#if active.length}
  <section class="@container flex flex-col gap-3 rounded-xl border bg-card p-4">
    <h3 class="text-sm font-semibold">既存の認証情報でツール取得を再開</h3>
    <div class="flex flex-col gap-3 @lg:flex-row @lg:items-center @lg:justify-between">
      {#if single}
        <span class="text-sm text-muted-foreground">
          {MCP_CREDENTIAL_KIND_WORDS[single.kind]}
        </span>
      {:else}
        <Field.Root class="min-w-0 flex-1">
          <Field.Label>使用する認証情報</Field.Label>
          <Select.Root
            bind:value={() => chosen, (value) => (selected = value)}
            disabled={attaching}
          >
            <Select.Item value="" disabled>選択してください</Select.Item>
            {#each active as item, index (item.credentialId)}
              <Select.Item value={item.credentialId}>
                {MCP_CREDENTIAL_KIND_WORDS[item.kind]}
                {index + 1}{item.expiresAt ? `（期限 ${formatDayTime(item.expiresAt)}）` : ''}
              </Select.Item>
            {/each}
          </Select.Root>
        </Field.Root>
      {/if}
      <Button
        variant="secondary"
        disabled={attaching || !chosen}
        onclick={() => void onattach(chosen)}
      >
        {attaching ? '再開中…' : '既存の認証情報で再開'}
      </Button>
    </div>
  </section>
{/if}
