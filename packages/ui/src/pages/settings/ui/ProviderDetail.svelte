<script lang="ts">
  import { reasonOf } from '#shared/api/failure.js'
  import { issueOf } from '#shared/lib/validation.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Card from '#shared/ui/card/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { credentials, providerCatalog, registerCredential } from '../api/settings.remote.js'
  import { CREDENTIAL_STATUS_WORDS, reauthCommand } from '../model/admin.js'
  import { reportCredentialChanged, reportRegistration, toastFailure } from '../model/feedback.js'
  import { LoginOption, Provider, Secret } from '../model/inputs.js'
  import { credentialReads } from '../model/settings-reads.js'
  import CredentialRegistrationForm from './CredentialRegistrationForm.svelte'
  import ProviderIcon from './ProviderIcon.svelte'
  import ReadFailed from './ReadFailed.svelte'
  import SearchModelField from './SearchModelField.svelte'
  import SubscriptionLogin from './SubscriptionLogin.svelte'
  import type { createRegistrationIds } from '../model/registration-ids.js'
  import type { createSubscriptionLogin } from '../model/subscription-login.svelte.js'

  let {
    provider,
    onsettled,
    registrationId,
    session,
  }: {
    provider: string
    onsettled: () => void
    session: ReturnType<typeof createSubscriptionLogin>
    registrationId: ReturnType<typeof createRegistrationIds>
  } = $props()

  const list = credentials()
  const catalog = providerCatalog()

  let secret = $state('')
  let clientId = $state('')
  let clientSecret = $state('')
  let gateway = $state('')
  let registering = $state(false)

  const current = $derived(
    (list.current ?? []).filter((credential) => credential.status !== 'revoked'),
  )
  const readable = $derived(list.current !== undefined && !list.error)
  const entry = $derived(catalog.current?.providers.find((item) => item.id === provider))
  const providerCredential = $derived(
    current.find((credential) => credential.provider === provider),
  )
  const secretError = $derived(secret === '' ? undefined : issueOf(Secret, secret))
  const registerDisabled = $derived(
    !readable ||
      registering ||
      secret === '' ||
      secretError !== undefined ||
      issueOf(Provider, provider) !== undefined,
  )

  // Only the fields shown for this provider are checked and sent, so a value typed
  // under another provider can neither block this sign-in nor reach the server.
  const usesClient = $derived(entry?.oauth?.flow === 'client')
  const usesGateway = $derived(!usesClient && provider === 'radius')
  const clientIdError = $derived(usesClient ? issueOf(LoginOption, clientId) : undefined)
  const clientSecretError = $derived(usesClient ? issueOf(LoginOption, clientSecret) : undefined)
  const gatewayError = $derived(usesGateway ? issueOf(LoginOption, gateway) : undefined)
  const loginOptions = $derived(
    usesClient ? { clientId, clientSecret } : usesGateway ? { gateway } : {},
  )
  const loginBlocked = $derived(
    (usesClient && (!clientId.trim() || !clientSecret.trim())) ||
      clientIdError !== undefined ||
      clientSecretError !== undefined ||
      gatewayError !== undefined,
  )

  async function register(expectedCredentialId: string | null): Promise<void> {
    registering = true
    let attempt: Awaited<ReturnType<typeof registrationId>> | undefined
    try {
      const inputs = { provider, secret }
      attempt = await registrationId(provider, secret)
      const receipt = await registerCredential({
        requestId: attempt.requestId,
        expectedCredentialId,
        ...inputs,
      })
      attempt.done()
      secret = ''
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
</script>

<div class="flex w-full max-w-full min-w-0 flex-col gap-6">
  <div class="flex min-w-0 flex-wrap items-start gap-3">
    <ProviderIcon {provider} />
    <div class="min-w-0 flex-1">
      <h2 class="type-lg leading-snug font-semibold text-pretty">{entry?.name ?? provider}</h2>
      <p class="mono-xs truncate text-muted-foreground">{provider}</p>
    </div>
    <div class="flex flex-wrap items-center gap-1.5">
      {#if providerCredential}
        <Badge variant={providerCredential.status === 'active' ? 'live' : 'destructive'}>
          {CREDENTIAL_STATUS_WORDS[providerCredential.status]}
        </Badge>
      {:else}
        <Badge>未接続</Badge>
      {/if}
      {#if entry?.oauth}
        <Badge variant="outline">{entry.oauth.subscription ? 'サブスクリプション' : 'OAuth'}</Badge>
      {/if}
      {#if entry?.apiKey}
        <Badge variant="outline">API キー</Badge>
      {/if}
      {#if catalog.current?.defaultProvider === provider}
        <Badge variant="running">初期モデル</Badge>
      {/if}
    </div>
  </div>

  {#if providerCredential?.status === 'needs_reauth'}
    <Callout.Root variant="destructive">
      <Callout.Title>{provider} は再ログインが必要です</Callout.Title>
      <Callout.Description>
        {#if entry?.oauth}
          下のログインからもう一度サインインしてください。
        {:else}
          ローカル開発環境で <code class="mono-sm">{reauthCommand(providerCredential)}</code>
          を実行してログインし直してください。
        {/if}
      </Callout.Description>
    </Callout.Root>
  {/if}

  {#if catalog.error}
    <ReadFailed
      title="プロバイダー一覧を読み込めませんでした"
      error={catalog.error}
      onretry={() => catalog.refresh()}
    />
  {/if}

  {#if list.error}
    <ReadFailed
      title="認証情報を読み込めませんでした"
      error={list.error}
      onretry={() => credentialReads.refresh()}
    />
  {/if}

  <Card.Root>
    <Card.Header>
      <Card.Title>API キー</Card.Title>
    </Card.Header>
    <Card.Content>
      <CredentialRegistrationForm
        class="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end"
        current={providerCredential}
        disabled={registerDisabled}
        onregister={register}
      >
        <input type="hidden" name="provider" value={provider} />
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
    </Card.Content>
  </Card.Root>

  {#if entry?.oauth}
    {#if usesClient}
      <div class="grid gap-4 sm:grid-cols-2">
        <Field.Root invalid={clientIdError !== undefined}>
          <Field.Label>Google クライアント ID</Field.Label>
          <Input bind:value={clientId} autocomplete="off" />
          <Field.Error message={clientIdError} />
        </Field.Root>
        <Field.Root invalid={clientSecretError !== undefined}>
          <Field.Label>Google クライアント シークレット</Field.Label>
          <Input type="password" bind:value={clientSecret} autocomplete="off" />
          <Field.Error message={clientSecretError} />
        </Field.Root>
      </div>
    {:else if usesGateway}
      <Field.Root invalid={gatewayError !== undefined}>
        <Field.Label>Radius ゲートウェイ</Field.Label>
        <Input bind:value={gateway} placeholder="https://radius.pi.dev" autocomplete="off" />
        <Field.Error message={gatewayError} />
      </Field.Root>
    {/if}
    <SubscriptionLogin
      {provider}
      providerName={entry.name}
      {session}
      {readable}
      {onsettled}
      blocked={loginBlocked}
      current={providerCredential}
      options={loginOptions}
    />
  {/if}

  {#if entry?.searchModels}
    <Card.Root>
      <Card.Header>
        <Card.Title>詳細設定</Card.Title>
      </Card.Header>
      <Card.Content>
        {#key provider}
          <SearchModelField
            {provider}
            models={entry.searchModels}
            current={entry.searchModel ?? null}
          />
        {/key}
      </Card.Content>
    </Card.Root>
  {/if}
</div>
