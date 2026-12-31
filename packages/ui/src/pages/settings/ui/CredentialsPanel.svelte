<script lang="ts">
  import { tick } from 'svelte'
  import { adminAgents } from '#features/manage-agent/api/agent-management.remote.js'
  import { answerWithin } from '#shared/api/answer-within.js'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { readAgain } from '#shared/api/read-again.js'
  import { formatDayTime } from '#shared/lib/dates.js'
  import { searchKey } from '#shared/lib/search.js'
  import * as Accordion from '#shared/ui/accordion/index.js'
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import { Loading } from '#shared/ui/loading/index.js'
  import { SearchInput } from '#shared/ui/search-input/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import { SegmentedControl } from '#shared/ui/toggle-group/index.js'
  import {
    credentials,
    providerCatalog,
    readCoverage,
    readCredentials,
    revokeReviewedCredential,
  } from '../api/settings.remote.js'
  import { providerName, reauthCommand } from '../model/admin.js'
  import { keepFiltersInUrl } from '../model/filters-in-url.js'
  import { PROVIDER_FILTERS, type ListNavigation } from '../model/list-navigation.svelte.js'
  import { createRevokeReview } from '../model/revoke.svelte.js'
  import { credentialReads } from '../model/settings-reads.js'
  import ApiKeyForm from './ApiKeyForm.svelte'
  import CredentialStatus from './CredentialStatus.svelte'
  import ProviderIcon from './ProviderIcon.svelte'
  import ProviderSummary from './ProviderSummary.svelte'
  import ReadFailed from './ReadFailed.svelte'
  import type { createRegistrationIds } from '../model/registration-ids.js'
  import type { CredentialMetadata } from '@kodama/agents/protocol'

  let {
    lists,
    onopen,
    onsettled,
    registrationId,
  }: {
    lists: ListNavigation
    onopen: (provider: string) => void
    onsettled: () => void
    registrationId: ReturnType<typeof createRegistrationIds>
  } = $props()

  keepFiltersInUrl('credentials', () => ({
    q: lists.filters.providers.trim(),
    kind: lists.filters.kind === 'all' ? undefined : lists.filters.kind,
  }))

  const list = credentials()
  const agents = adminAgents()
  const catalog = providerCatalog()

  const review = createRevokeReview({ coverage: readCoverage }, () => {
    void credentialReads.refresh().then(async () => {
      await tick()
      for (const dialog of document.querySelectorAll('dialog[role="alertdialog"]'))
        if (dialog instanceof HTMLDialogElement && dialog.open) dialog.close()
      toast('この認証情報はすでに失効しています', {
        description: '登録済みの認証情報をもう一度確認してください。',
      })
    })
  })
  let revokingNow = $state(false)
  const current = $derived(
    (list.current ?? [])
      .filter((credential) => credential.status !== 'revoked')
      .toSorted((a, b) => a.provider.localeCompare(b.provider)),
  )
  const readable = $derived(list.current !== undefined && !list.error)
  const entries = $derived(catalog.current?.providers ?? [])
  const providerNames = $derived(new Map(entries.map((entry) => [entry.id, entry.name])))
  const connectedIds = $derived(new Set(current.map((credential) => credential.provider)))
  const COMMON_PROVIDERS = ['openai', 'anthropic', 'google', 'openrouter', 'github-copilot']
  function rank(id: string): number {
    if (connectedIds.has(id)) return -1
    const index = COMMON_PROVIDERS.indexOf(id)
    return index === -1 ? COMMON_PROVIDERS.length : index
  }
  const needle = $derived(searchKey(lists.filters.providers))
  const visible = $derived(
    entries
      .filter((entry) => {
        const haystack = [entry.name, entry.id, entry.oauth?.name, entry.oauth?.label].join(' ')
        if (!searchKey(haystack).includes(needle)) return false
        if (lists.filters.kind === 'connected') return connectedIds.has(entry.id)
        if (lists.filters.kind === 'subscription') return entry.oauth !== undefined
        if (lists.filters.kind === 'key') return entry.apiKey
        return true
      })
      .toSorted((a, b) => rank(a.id) - rank(b.id)),
  )
  const names = $derived(
    new Map((agents.current ?? []).map((agent) => [agent.agentId, agent.displayName])),
  )
  const needsReauth = $derived(current.filter((credential) => credential.status === 'needs_reauth'))

  function nameList(ids: readonly string[]): string {
    const known = ids.flatMap((id) => names.get(id) ?? [])
    const unnamed = ids.length - known.length
    return [
      ...known,
      ...(unnamed > 0 ? [`名前を取得できないエージェント ${unnamed} 件`] : []),
    ].join('、')
  }

  async function revoke(credential: CredentialMetadata): Promise<void> {
    revokingNow = true
    try {
      const status = await review.confirm(credential.credentialId, revokeReviewedCredential)
      if (status === 'revoked') toast('失効させました', { variant: 'success' })
    } catch (error) {
      const now = await answerWithin(readCredentials()).then(
        (rows) =>
          rows.find((credentialRow) => credentialRow.credentialId === credential.credentialId),
        () => undefined,
      )
      if (now === undefined)
        toast('失効できたか分かりません', {
          description: formatFailureReason(error),
          variant: 'destructive',
        })
      else if (now.status === 'revoked')
        toast('失効させましたが、後処理の完了を確認できませんでした', {
          description: formatFailureReason(error),
          variant: 'destructive',
        })
      else
        toast('失効できませんでした', {
          description: formatFailureReason(error),
          variant: 'destructive',
        })
    } finally {
      onsettled()
      revokingNow = false
    }
  }
</script>

<div class="flex w-full max-w-full min-w-0 flex-col gap-6">
  {#if current.length === 0 && readable}
    <p class="text-sm text-muted-foreground">まだ接続されていません</p>
  {/if}

  {#each needsReauth as credential (credential.credentialId)}
    <Callout.Root variant="destructive">
      <Callout.Title>
        {providerName(credential.provider, providerNames)} は再ログインが必要です
      </Callout.Title>
      <Callout.Description>
        {#if entries.find((entry) => entry.id === credential.provider)?.oauth}
          <Button size="sm" variant="secondary" onclick={() => onopen(credential.provider)}>
            再ログイン
          </Button>
        {:else}
          ローカル開発環境で <code class="mono-sm">{reauthCommand(credential)}</code>
          を実行してログインし直してください。
        {/if}
      </Callout.Description>
    </Callout.Root>
  {/each}

  <div class="flex flex-col gap-3">
    <SearchInput label="プロバイダーを検索" bind:value={lists.filters.providers} />
    <SegmentedControl
      label="プロバイダーの絞り込み"
      options={PROVIDER_FILTERS}
      selected={lists.filters.kind}
      onselect={(item) => (lists.filters.kind = item.id)}
    />
  </div>

  {#if catalog.error}
    <ReadFailed
      title="プロバイダー一覧を読み込めませんでした"
      error={catalog.error}
      onretry={() => catalog.refresh()}
    />
  {:else if !catalog.current}
    <Loading label="プロバイダーを読み込んでいます…" onretry={() => readAgain(catalog)} />
  {:else}
    <div class="grid w-full min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,19rem),1fr))] gap-2">
      {#each visible as entry (entry.id)}
        {const connected = $derived(current.find((credential) => credential.provider === entry.id))}
        <article class="min-w-0" aria-label={entry.name} {@attach lists.item(entry.id)}>
          <ProviderSummary
            {entry}
            provider={entry.id}
            {readable}
            credential={connected}
            isDefault={catalog.current?.defaultProvider === entry.id}
            onopen={() => onopen(entry.id)}
          />
        </article>
      {:else}
        <p class="col-span-full py-4 text-center text-sm text-muted-foreground" role="status">
          一致するプロバイダーはありません。
        </p>
      {/each}
    </div>
  {/if}

  <Accordion.Item class="rounded-xl border px-4 py-1">
    <Accordion.Trigger class="cursor-pointer">カタログにない提供元</Accordion.Trigger>
    <ApiKeyForm
      providerLabel={(id) => providerName(id, providerNames)}
      credentials={current}
      {readable}
      {registrationId}
      {onsettled}
    />
  </Accordion.Item>

  {#if list.error}
    <ReadFailed
      title="認証情報を読み込めませんでした"
      error={list.error}
      onretry={() => credentialReads.refresh()}
    />
  {:else if current.length}
    <section class="flex flex-col gap-2">
      <h3 class="text-sm font-semibold">登録済みの認証情報</h3>
      <Table.Records
        label="登録済みの認証情報"
        columns={[
          '提供元',
          { label: '状態', class: 'w-24' },
          { label: '最後の利用', class: 'w-40' },
          { label: '有効期限', class: 'w-40' },
          { label: '操作', class: 'w-20 text-end' },
        ]}
      >
        {#each current as credential (credential.credentialId)}
          <Table.Record>
            <Table.RecordCell kind="title">
              <Table.RecordLink
                {@attach lists.item(credential.provider)}
                onclick={() => onopen(credential.provider)}
              >
                <ProviderIcon provider={credential.provider} size="sm" />
                {providerName(credential.provider, providerNames)}
              </Table.RecordLink>
              <div class="text-xs font-normal text-muted-foreground tabular-nums">
                {formatDayTime(credential.createdAt)} に登録
              </div>
            </Table.RecordCell>
            <Table.RecordCell kind="status">
              <CredentialStatus status={credential.status} />
              {#if credential.refreshFailures > 0}
                <div class="text-xs text-muted-foreground">
                  更新失敗 {credential.refreshFailures} 回
                </div>
              {/if}
            </Table.RecordCell>
            <Table.RecordCell
              label="最後の利用"
              blank={!credential.lastUsedAt}
              class="tabular-nums"
            >
              {credential.lastUsedAt ? formatDayTime(credential.lastUsedAt) : ''}
            </Table.RecordCell>
            <Table.RecordCell label="有効期限" blank={!credential.expiresAt} class="tabular-nums">
              {credential.expiresAt ? formatDayTime(credential.expiresAt) : ''}
            </Table.RecordCell>
            <Table.RecordCell kind="actions">
              <AlertDialog.Root
                bind:open={
                  () => review.credentialId === credential.credentialId,
                  (next) =>
                    next
                      ? void review.open(credential.credentialId)
                      : review.close(credential.credentialId)
                }
              >
                <AlertDialog.Trigger variant="destructive" size="sm">失効</AlertDialog.Trigger>
                <AlertDialog.Content>
                  <AlertDialog.Header>
                    <AlertDialog.Title>
                      {providerName(credential.provider, providerNames)}
                      の認証情報を失効させますか？
                    </AlertDialog.Title>
                    <AlertDialog.Description>
                      {formatDayTime(credential.createdAt)} に登録した認証情報です。
                      {#if review.changed}
                        影響するエージェントが変わったため失効しませんでした。新しい対象を確認してください。
                      {/if}
                      {#if
                        review.credentialId !== credential.credentialId ||
                        (review.agents === undefined && review.failure === undefined)
                      }
                        影響するエージェントを確認しています…
                      {:else if review.failure !== undefined}
                        影響するエージェントを確認できませんでした。
                      {:else if review.agents !== undefined && review.agents.length > 0}
                        {providerName(credential.provider, providerNames)}
                        を使う次のエージェントは、認証情報を登録し直すまで応答できなくなります：{nameList(
                          review.agents,
                        )}。
                      {:else}
                        {providerName(credential.provider, providerNames)}
                        を使うエージェントはありません。
                      {/if}
                      暗号化されたキーは削除され、元に戻せません。
                    </AlertDialog.Description>
                  </AlertDialog.Header>
                  {#if
                    review.credentialId === credential.credentialId && review.failure !== undefined
                  }
                    <ReadFailed
                      title="影響を確認できませんでした"
                      error={review.failure}
                      onretry={() => void review.open(credential.credentialId)}
                    />
                  {/if}
                  <AlertDialog.Footer>
                    <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
                    <AlertDialog.Action
                      variant="destructive"
                      disabled={
                        revokingNow ||
                        review.credentialId !== credential.credentialId ||
                        review.agents === undefined
                      }
                      onclick={(event) => {
                        event.preventDefault()
                        void revoke(credential)
                      }}
                    >
                      失効
                    </AlertDialog.Action>
                  </AlertDialog.Footer>
                </AlertDialog.Content>
              </AlertDialog.Root>
            </Table.RecordCell>
          </Table.Record>
        {/each}
      </Table.Records>
    </section>
  {/if}
</div>
