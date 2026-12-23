<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right'
  import Search from '@lucide/svelte/icons/search'
  import { tick } from 'svelte'
  import { adminAgents } from '#features/manage-agent/api/agent-management.remote.js'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { cn } from '#shared/lib/utils.js'
  import { issueOf } from '#shared/lib/validation.js'
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import {
    credentials,
    providerCatalog,
    readCoverage,
    readCredentials,
    revokeReviewedCredential,
  } from '../api/settings.remote.js'
  import {
    CREDENTIAL_STATUS_WORDS,
    formatTime,
    providerName,
    reauthCommand,
  } from '../model/admin.js'
  import { Provider, Secret } from '../model/inputs.js'
  import { submitCredentialRegistration } from '../model/register-credential.js'
  import { createRevokeReview } from '../model/revoke.svelte.js'
  import { credentialReads } from '../model/settings-reads.js'
  import CredentialRegistrationForm from './CredentialRegistrationForm.svelte'
  import ProviderIcon from './ProviderIcon.svelte'
  import ReadFailed from './ReadFailed.svelte'
  import type { createRegistrationIds } from '../model/registration-ids.js'
  import type { CredentialMetadata } from '@kodama/agents/protocol'

  let {
    onopen,
    onsettled,
    registrationId,
  }: {
    onopen: (provider: string) => void
    onsettled: () => void
    registrationId: ReturnType<typeof createRegistrationIds>
  } = $props()

  const list = credentials()
  const agents = adminAgents()
  const catalog = providerCatalog()

  let query = $state('')
  let filter = $state<'all' | 'connected' | 'subscription' | 'key'>('all')
  let secret = $state('')
  let customId = $state('')
  let customOpen = $state(false)
  let registering = $state(false)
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
  const filters = [
    { id: 'all', label: 'すべて' },
    { id: 'connected', label: '接続済み' },
    { id: 'subscription', label: 'サブスクリプション' },
    { id: 'key', label: 'API キー' },
  ] as const

  const current = $derived(
    (list.current ?? [])
      .filter((credential) => credential.status !== 'revoked')
      .toSorted((a, b) => a.provider.localeCompare(b.provider)),
  )
  const readable = $derived(list.current !== undefined && !list.error)
  const entries = $derived(catalog.current?.providers ?? [])
  const providerNames = $derived(new Map(entries.map((entry) => [entry.id, entry.name])))
  const connectedIds = $derived(new Set(current.map((credential) => credential.provider)))
  const visible = $derived(
    entries
      .filter((entry) => {
        const haystack =
          `${entry.name} ${entry.id} ${entry.oauth?.name ?? ''} ${entry.oauth?.label ?? ''}`.toLocaleLowerCase()
        if (query.trim() && !haystack.includes(query.trim().toLocaleLowerCase())) return false
        if (filter === 'connected') return connectedIds.has(entry.id)
        if (filter === 'subscription') return entry.oauth !== undefined
        if (filter === 'key') return entry.apiKey
        return true
      })
      .toSorted((a, b) => Number(connectedIds.has(b.id)) - Number(connectedIds.has(a.id))),
  )
  const registerProvider = $derived(customId.trim())
  const providerCredential = $derived(
    current.find((credential) => credential.provider === registerProvider),
  )
  const secretError = $derived(secret === '' ? undefined : issueOf(Secret, secret))
  const customIdError = $derived(customId.trim() === '' ? undefined : issueOf(Provider, customId))
  const registerDisabled = $derived(
    !readable ||
      registering ||
      secret === '' ||
      secretError !== undefined ||
      issueOf(Provider, registerProvider) !== undefined,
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

  async function register(expectedCredentialId: string | null): Promise<void> {
    registering = true
    try {
      await submitCredentialRegistration({
        provider: registerProvider,
        secret,
        expectedCredentialId,
        registrationId,
        onRegistered: () => {
          secret = ''
          customId = ''
        },
        onSettled: onsettled,
      })
    } finally {
      registering = false
    }
  }

  async function revoke(credential: CredentialMetadata): Promise<void> {
    revokingNow = true
    try {
      const status = await review.confirm(credential.credentialId, revokeReviewedCredential)
      if (status === 'revoked') toast('失効させました', { variant: 'success', duration: 4000 })
    } catch (error) {
      const now = await readCredentials().then(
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
    <Callout.Root>
      <Callout.Title>まだ接続されていません</Callout.Title>
      <Callout.Description>どの提供元からでも始められます。</Callout.Description>
    </Callout.Root>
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

  <p class="text-sm text-muted-foreground">
    提供元ごとに 1 件。API キーとログインは併用できません。
  </p>

  <div class="flex flex-col gap-3">
    <Field.Root>
      <Field.Label class="sr-only">プロバイダーを検索</Field.Label>
      <div class="relative">
        <Search
          class="pointer-events-none absolute inset-s-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input class="ps-9" type="search" placeholder="プロバイダーを検索" bind:value={query} />
      </div>
    </Field.Root>
    <div
      class="grid w-full grid-cols-2 gap-1 rounded-lg bg-muted p-1 sm:flex sm:w-fit sm:flex-wrap"
      role="group"
      aria-label="プロバイダーの絞り込み"
    >
      {#each filters as item (item.id)}
        <button
          type="button"
          class={cn(
            'rounded-md border border-transparent px-3 py-1.5 text-sm font-semibold',
            filter === item.id
              ? 'bg-background text-foreground shadow-sm'
              : 'bg-transparent text-muted-foreground hover:text-foreground',
          )}
          aria-pressed={filter === item.id}
          onclick={() => (filter = item.id)}
        >
          {item.label}
        </button>
      {/each}
    </div>
  </div>

  {#if catalog.error}
    <ReadFailed
      title="プロバイダー一覧を読み込めませんでした"
      error={catalog.error}
      onretry={() => catalog.refresh()}
    />
  {/if}

  <div class="grid w-full min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
    {#each visible as entry (entry.id)}
      {const connected = $derived(current.find((credential) => credential.provider === entry.id))}
      <article
        class="flex max-w-full min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-4"
        aria-label={entry.name}
      >
        <div class="flex min-w-0 items-start gap-3">
          <ProviderIcon provider={entry.id} />
          <div class="min-w-0 flex-1">
            <h3 class="leading-snug font-semibold text-pretty">{entry.name}</h3>
          </div>
          {#if connected}
            <Badge variant={connected.status === 'active' ? 'live' : 'destructive'}>
              {CREDENTIAL_STATUS_WORDS[connected.status]}
            </Badge>
          {:else}
            <Badge>未接続</Badge>
          {/if}
        </div>
        <div class="flex flex-wrap gap-1.5">
          {#if entry.oauth}
            <Badge variant="outline">
              {entry.oauth.subscription ? 'サブスクリプション' : 'OAuth'}
            </Badge>
          {/if}
          {#if entry.apiKey}
            <Badge variant="outline">API キー</Badge>
          {/if}
          {#if catalog.current?.defaultProvider === entry.id}
            <Badge variant="running">初期モデル</Badge>
          {/if}
        </div>
        <div class="mt-auto flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onclick={() => onopen(entry.id)}>
            設定
            <ChevronRight class="size-4" aria-hidden="true" />
          </Button>
        </div>
      </article>
    {:else}
      <p class="text-sm text-muted-foreground md:col-span-2">該当なし</p>
    {/each}
  </div>

  <details
    class="rounded-xl border p-4"
    ontoggle={(event) => {
      customOpen = event.currentTarget.open
    }}
  >
    <summary class="cursor-pointer text-sm font-semibold">カタログにない提供元</summary>
    {#if customOpen}
      <CredentialRegistrationForm
        class="mt-4 grid gap-4 sm:grid-cols-[12rem_1fr_auto] sm:items-end"
        current={providerCredential}
        providerLabel={providerName(registerProvider, providerNames)}
        disabled={registerDisabled}
        onregister={register}
      >
        <Field.Root invalid={customIdError !== undefined}>
          <Field.Label>提供元</Field.Label>
          <Input name="provider" bind:value={customId} required readonly={registering} />
          <Field.Error message={customIdError} />
        </Field.Root>
        <Field.Root invalid={secretError !== undefined}>
          <Field.Label>キー</Field.Label>
          <Input
            name="secret"
            type="password"
            autocomplete="off"
            bind:value={secret}
            required
            readonly={registering}
          />
          <Field.Error message={secretError} />
        </Field.Root>
        <Button type="submit" disabled={registerDisabled}>
          {providerCredential ? 'API キーで置き換える' : '登録'}
        </Button>
      </CredentialRegistrationForm>
    {/if}
  </details>

  {#if list.error}
    <ReadFailed
      title="認証情報を読み込めませんでした"
      error={list.error}
      onretry={() => credentialReads.refresh()}
    />
  {/if}

  <Table.Root label="登録済みの認証情報" class="@max-sm:block">
    <Table.Header class="@max-sm:hidden">
      <Table.Row>
        <Table.Head>提供元</Table.Head>
        <Table.Head>状態</Table.Head>
        <Table.Head>最後の利用</Table.Head>
        <Table.Head>有効期限</Table.Head>
        <Table.Head class="text-end">失効</Table.Head>
      </Table.Row>
    </Table.Header>
    <Table.Body class="@max-sm:flex @max-sm:flex-col @max-sm:gap-3">
      {#each current as credential (credential.credentialId)}
        <Table.Row class="@max-sm:block @max-sm:rounded-xl @max-sm:border @max-sm:p-4">
          <Table.Cell class="@max-sm:block @max-sm:border-0 @max-sm:p-0">
            <div class="flex items-center gap-2 font-semibold">
              <ProviderIcon provider={credential.provider} size="sm" />
              <button
                type="button"
                class="w-fit text-start font-semibold underline-offset-4 hover:underline"
                onclick={() => onopen(credential.provider)}
              >
                {providerName(credential.provider, providerNames)}
              </button>
            </div>
            <div class="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
              {formatTime(credential.createdAt)} に登録
            </div>
          </Table.Cell>
          <Table.Cell class="@max-sm:block @max-sm:border-0 @max-sm:p-0 @max-sm:pt-2">
            <span class="hidden text-xs text-muted-foreground @max-sm:block">状態</span>
            <Badge variant={credential.status === 'active' ? 'live' : 'destructive'}>
              {CREDENTIAL_STATUS_WORDS[credential.status]}
            </Badge>
            {#if credential.refreshFailures > 0}
              <div class="text-xs text-muted-foreground">
                更新失敗 {credential.refreshFailures} 回
              </div>
            {/if}
          </Table.Cell>
          <Table.Cell
            class="whitespace-nowrap tabular-nums @max-sm:block @max-sm:border-0 @max-sm:p-0 @max-sm:pt-2"
          >
            <span class="hidden text-xs text-muted-foreground @max-sm:block">最後の利用</span>
            {formatTime(credential.lastUsedAt)}
          </Table.Cell>
          <Table.Cell
            class="whitespace-nowrap tabular-nums @max-sm:block @max-sm:border-0 @max-sm:p-0 @max-sm:pt-1"
          >
            <span class="hidden text-xs text-muted-foreground @max-sm:block">有効期限</span>
            {formatTime(credential.expiresAt)}
          </Table.Cell>
          <Table.Cell
            class="text-end @max-sm:block @max-sm:border-0 @max-sm:p-0 @max-sm:pt-3 @max-sm:text-start"
          >
            <AlertDialog.Root
              bind:open={
                () => review.credentialId === credential.credentialId,
                (next) =>
                  next
                    ? void review.open(credential.credentialId)
                    : review.close(credential.credentialId)
              }
            >
              <AlertDialog.Trigger>失効</AlertDialog.Trigger>
              <AlertDialog.Content>
                <AlertDialog.Header>
                  <AlertDialog.Title>
                    {providerName(credential.provider, providerNames)} の認証情報を失効させますか？
                  </AlertDialog.Title>
                  <AlertDialog.Description>
                    {formatTime(credential.createdAt)} に登録した認証情報です。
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
          </Table.Cell>
        </Table.Row>
      {/each}
    </Table.Body>
  </Table.Root>
  {#if list.current !== undefined && current.length === 0}
    <p class="text-sm text-muted-foreground">まだ登録されていません。</p>
  {/if}
</div>
