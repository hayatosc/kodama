<script lang="ts">
  import { KeyRound, Search } from '@lucide/svelte'
  import { tick } from 'svelte'
  import { reasonOf } from '#shared/api/failure.js'
  import { cn } from '#shared/lib/utils.js'
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Card from '#shared/ui/card/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import {
    adminAgents,
    credentials,
    probeCredential,
    providerCatalog,
    readCoverage,
    readCredentials,
    registerCredential,
    revokeReviewedCredential,
  } from '../api/settings.remote.js'
  import {
    CREDENTIAL_STATUS_WORDS,
    formatTime,
    PROVIDER_PATTERN,
    reauthCommand,
  } from '../model/admin.js'
  import { reportCredentialChanged, reportRegistration, toastFailure } from '../model/feedback.js'
  import { createRevokeReview } from '../model/revoke.svelte.js'
  import { credentialReads } from '../model/settings-reads.js'
  import CredentialRegistrationForm from './CredentialRegistrationForm.svelte'
  import ReadFailed from './ReadFailed.svelte'
  import SubscriptionLogin from './SubscriptionLogin.svelte'
  import type { createRegistrationIds } from '../model/registration-ids.js'
  import type { createSubscriptionLogin } from '../model/subscription-login.svelte.js'
  import type { CredentialMetadata, ProviderCatalogEntry } from '@kodama/agents/protocol'

  let {
    onsettled,
    registrationId,
    session,
  }: {
    onsettled: () => void
    session: ReturnType<typeof createSubscriptionLogin>
    registrationId: ReturnType<typeof createRegistrationIds>
  } = $props()

  const list = credentials()
  const agents = adminAgents()
  const catalog = providerCatalog()

  let selected = $state('openai')
  let query = $state('')
  let filter = $state<'all' | 'connected' | 'subscription' | 'key'>('all')
  let secret = $state('')
  let customId = $state('')
  let customOpen = $state(false)
  let clientId = $state('')
  let clientSecret = $state('')
  let registering = $state(false)
  let probing = $state(false)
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
  let login: SubscriptionLogin | undefined = $state()
  let detail = $state<HTMLElement | null>(null)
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
  const selectedEntry = $derived(entries.find((entry) => entry.id === selected))
  const registerProvider = $derived(customOpen && customId.trim() ? customId.trim() : selected)
  const providerCredential = $derived(
    current.find((credential) => credential.provider === registerProvider),
  )
  const registerDisabled = $derived(
    !readable || registering || secret.trim().length < 8 || registerProvider.trim().length === 0,
  )
  const names = $derived(
    new Map((agents.current ?? []).map((agent) => [agent.agentId, agent.displayName])),
  )
  const needsReauth = $derived(current.filter((credential) => credential.status === 'needs_reauth'))
  const clientBlocked = $derived(
    selectedEntry?.oauth?.flow === 'client' && (!clientId.trim() || !clientSecret.trim()),
  )

  function nameList(ids: readonly string[]): string {
    const known = ids.flatMap((id) => names.get(id) ?? [])
    const unnamed = ids.length - known.length
    return [
      ...known,
      ...(unnamed > 0 ? [`名前を取得できないエージェント ${unnamed} 件`] : []),
    ].join('、')
  }

  async function choose(entry: ProviderCatalogEntry): Promise<void> {
    selected = entry.id
    customOpen = false
    secret = ''
    await tick()
    detail?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }

  async function register(expectedCredentialId: string | null): Promise<void> {
    registering = true
    let attempt: Awaited<ReturnType<typeof registrationId>> | undefined
    try {
      const inputs = { provider: registerProvider, secret }
      attempt = await registrationId(registerProvider, secret)
      const receipt = await registerCredential({
        requestId: attempt.requestId,
        expectedCredentialId,
        ...inputs,
      })
      attempt.done()
      secret = ''
      customId = ''
      reportRegistration(receipt, '認証情報を登録しました')
    } catch (error) {
      if (reasonOf(error) === 'credential_changed') reportCredentialChanged()
      else {
        const outcome = toastFailure(
          {
            refused: '認証情報を登録できませんでした',
            unknown: '認証情報を登録できたか分かりません',
          },
          error,
        )
        if (outcome === 'refused') attempt?.done()
      }
    } finally {
      onsettled()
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
        toast('失効できたか分かりません', { description: reasonOf(error), variant: 'destructive' })
      else if (now.status === 'revoked')
        toast('失効させましたが、後処理の完了を確認できませんでした', {
          description: reasonOf(error),
          variant: 'destructive',
        })
      else toast('失効できませんでした', { description: reasonOf(error), variant: 'destructive' })
    } finally {
      onsettled()
      revokingNow = false
    }
  }

  async function probe(provider: string): Promise<void> {
    probing = true
    try {
      const result = await probeCredential(provider)
      toast('認証情報を確認しました', {
        description: result.source,
        variant: 'success',
        duration: 4000,
      })
    } catch (error) {
      toast('認証情報を確認できませんでした', {
        description: reasonOf(error),
        variant: 'destructive',
      })
    } finally {
      probing = false
    }
  }

  async function reauth(provider: string): Promise<void> {
    selected = provider
    customOpen = false
    await tick()
    await login?.begin()
  }
</script>

<div class="flex w-full max-w-full min-w-0 flex-col gap-6">
  {#if current.length === 0 && readable}
    <Callout.Root>
      <Callout.Title>プロバイダーはまだ接続されていません</Callout.Title>
      <Callout.Description>
        API キーかサブスクリプションで、どの提供元からでも Kodama を始められます。OpenAI
        を先に用意する必要はありません。
      </Callout.Description>
    </Callout.Root>
  {/if}

  {#each needsReauth as credential (credential.credentialId)}
    {@const reauthInSettings =
      entries.find((entry) => entry.id === credential.provider)?.oauth?.flow !== 'cli' &&
      entries.find((entry) => entry.id === credential.provider)?.oauth !== undefined}
    <Callout.Root variant="destructive">
      <Callout.Title>{credential.provider} は再ログインが必要です</Callout.Title>
      <Callout.Description>
        {#if reauthInSettings}
          <Button size="sm" variant="secondary" onclick={() => void reauth(credential.provider)}>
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
    認証情報は提供元ごとに 1 件だけ登録できます。API キーとサブスクリプションは併用できません。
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
      class="flex min-w-0 flex-wrap gap-1 rounded-lg bg-muted p-1"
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
      {@const connected = current.find((credential) => credential.provider === entry.id)}
      <article
        class={cn(
          'flex max-w-full min-w-0 flex-col gap-3 rounded-xl border bg-card p-4',
          selected === entry.id ? 'border-foreground bg-muted' : 'border-border',
        )}
        aria-label={entry.name}
      >
        <div class="flex min-w-0 items-start gap-3">
          <span
            class="grid size-10 shrink-0 place-items-center rounded-lg bg-background text-sm font-semibold"
            aria-hidden="true"
          >
            {entry.name.slice(0, 1)}
          </span>
          <div class="min-w-0 flex-1">
            <h3 class="leading-snug font-semibold text-pretty">{entry.name}</h3>
            <p class="truncate text-xs text-muted-foreground">{entry.id}</p>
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
            <Badge variant="outline"
              >{entry.oauth.subscription ? 'サブスクリプション' : 'OAuth'}</Badge
            >
          {/if}
          {#if entry.apiKey}
            <Badge variant="outline">API キー</Badge>
          {/if}
          {#if catalog.current?.defaultProvider === entry.id}
            <Badge variant="running">初期モデル</Badge>
          {/if}
        </div>
        <div class="mt-auto flex flex-wrap gap-2">
          <Button
            size="sm"
            variant={selected === entry.id ? 'secondary' : 'ghost'}
            aria-pressed={selected === entry.id}
            onclick={() => void choose(entry)}
          >
            {selected === entry.id ? '選択中' : '選ぶ'}
          </Button>
          {#if connected}
            <Button
              size="sm"
              variant="ghost"
              disabled={probing}
              onclick={() => void probe(entry.id)}
            >
              確認
            </Button>
          {/if}
        </div>
      </article>
    {:else}
      <p class="text-sm text-muted-foreground md:col-span-2">
        条件に合うプロバイダーはありません。
      </p>
    {/each}
  </div>

  {#if !customOpen && visible.some((entry) => entry.id === selected)}
    <section bind:this={detail} class="flex min-w-0 scroll-mt-4 flex-col gap-4">
      <Card.Root>
        <Card.Header>
          <Card.Title>API キーを登録</Card.Title>
          <Card.Description>
            {selectedEntry?.name ?? selected} の API キーです。カタログのカードで提供元を切り替えます。
          </Card.Description>
        </Card.Header>
        <Card.Content>
          <CredentialRegistrationForm
            class="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end"
            current={providerCredential}
            disabled={registerDisabled}
            onregister={register}
          >
            <input type="hidden" name="provider" value={registerProvider} />
            <Field.Root>
              <Field.Label>キー</Field.Label>
              <Input
                name="secret"
                type="password"
                autocomplete="off"
                bind:value={secret}
                required
                minlength={8}
                readonly={registering}
              />
            </Field.Root>
            <Button type="submit" disabled={registerDisabled}>
              {providerCredential ? 'API キーで置き換える' : '登録'}
            </Button>
          </CredentialRegistrationForm>
        </Card.Content>
      </Card.Root>
      {#if selectedEntry?.oauth?.flow === 'cli'}
        <Card.Root>
          <Card.Header>
            <Card.Title>{selectedEntry.name} でログイン</Card.Title>
            <Card.Description>
              このサブスクリプションはターミナルでログインします。Pi
              がブラウザかデバイスコードを案内します。ログイン後のトークン更新はこちらで行います。
            </Card.Description>
          </Card.Header>
          <Card.Content>
            <code class="mono-sm">{reauthCommand({ provider: selected })}</code>
          </Card.Content>
        </Card.Root>
      {:else if selectedEntry?.oauth}
        {#if selectedEntry.oauth.flow === 'client'}
          <div class="grid gap-4 sm:grid-cols-2">
            <Field.Root>
              <Field.Label>Google クライアント ID</Field.Label>
              <Input bind:value={clientId} autocomplete="off" />
            </Field.Root>
            <Field.Root>
              <Field.Label>Google クライアント シークレット</Field.Label>
              <Input type="password" bind:value={clientSecret} autocomplete="off" />
            </Field.Root>
          </div>
        {/if}
        <SubscriptionLogin
          bind:this={login}
          provider={selected}
          providerName={selectedEntry.name}
          {session}
          {readable}
          {onsettled}
          blocked={clientBlocked}
          current={current.find((credential) => credential.provider === selected)}
          options={{ clientId, clientSecret }}
        />
      {/if}
    </section>
  {/if}

  <details
    class="rounded-xl border p-4"
    ontoggle={(event) => {
      customOpen = event.currentTarget.open
    }}
  >
    <summary class="cursor-pointer text-sm font-semibold">カタログにない提供元</summary>
    {#if customOpen}
      <p class="mt-2 text-sm text-muted-foreground">
        Pi のカタログにない ID でも API キーは保存できます。モデル一覧には出ません。
      </p>
      <CredentialRegistrationForm
        class="mt-4 grid gap-4 sm:grid-cols-[12rem_1fr_auto] sm:items-end"
        current={providerCredential}
        disabled={registerDisabled}
        onregister={register}
      >
        <Field.Root>
          <Field.Label>提供元</Field.Label>
          <Input
            name="provider"
            bind:value={customId}
            required
            pattern={PROVIDER_PATTERN}
            readonly={registering}
          />
        </Field.Root>
        <Field.Root>
          <Field.Label>キー</Field.Label>
          <Input
            name="secret"
            type="password"
            autocomplete="off"
            bind:value={secret}
            required
            minlength={8}
            readonly={registering}
          />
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

  <Table.Root label="登録済みの認証情報">
    <Table.Header>
      <Table.Row>
        <Table.Head>提供元</Table.Head>
        <Table.Head>状態</Table.Head>
        <Table.Head>最後の利用</Table.Head>
        <Table.Head>有効期限</Table.Head>
        <Table.Head class="text-end">失効</Table.Head>
      </Table.Row>
    </Table.Header>
    <Table.Body>
      {#each current as credential (credential.credentialId)}
        <Table.Row>
          <Table.Cell>
            <div class="flex items-center gap-2 font-semibold">
              <KeyRound class="size-4 text-muted-foreground" aria-hidden="true" />
              {credential.provider}
            </div>
            <div class="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
              {formatTime(credential.createdAt)} に登録
            </div>
          </Table.Cell>
          <Table.Cell>
            <Badge variant={credential.status === 'active' ? 'live' : 'destructive'}>
              {CREDENTIAL_STATUS_WORDS[credential.status]}
            </Badge>
            {#if credential.refreshFailures > 0}
              <div class="text-xs text-muted-foreground">
                更新失敗 {credential.refreshFailures} 回
              </div>
            {/if}
          </Table.Cell>
          <Table.Cell class="whitespace-nowrap tabular-nums"
            >{formatTime(credential.lastUsedAt)}</Table.Cell
          >
          <Table.Cell class="whitespace-nowrap tabular-nums"
            >{formatTime(credential.expiresAt)}</Table.Cell
          >
          <Table.Cell class="text-end">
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
                  <AlertDialog.Title
                    >{credential.provider} の認証情報を失効させますか？</AlertDialog.Title
                  >
                  <AlertDialog.Description>
                    {formatTime(credential.createdAt)} に登録した認証情報です。
                    {#if review.changed}
                      影響するエージェントが変わったため失効しませんでした。新しい対象を確認してください。
                    {/if}
                    {#if review.credentialId !== credential.credentialId || (review.agents === undefined && review.failure === undefined)}
                      影響するエージェントを確認しています…
                    {:else if review.failure !== undefined}
                      影響するエージェントを確認できませんでした。
                    {:else if review.agents !== undefined && review.agents.length > 0}
                      {credential.provider} を使う次のエージェントは、認証情報を登録し直すまで応答できなくなります：{nameList(
                        review.agents,
                      )}。
                    {:else}
                      {credential.provider} を使うエージェントはありません。
                    {/if}
                    暗号化されたキーは削除され、元に戻せません。
                  </AlertDialog.Description>
                </AlertDialog.Header>
                {#if review.credentialId === credential.credentialId && review.failure !== undefined}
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
                    disabled={revokingNow ||
                      review.credentialId !== credential.credentialId ||
                      review.agents === undefined}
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
