<script lang="ts">
  import { readAgain } from '#shared/api/read-again.js'
  import { issueOf } from '#shared/lib/validation.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { Loading } from '#shared/ui/loading/index.js'
  import * as Section from '#shared/ui/section/index.js'
  import { credentials, providerCatalog } from '../api/settings.remote.js'
  import { reauthCommand } from '../model/admin.js'
  import { LoginOption } from '../model/inputs.js'
  import { credentialReads } from '../model/settings-reads.js'
  import ApiKeyForm from './ApiKeyForm.svelte'
  import ProviderSummary from './ProviderSummary.svelte'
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

  let clientId = $state('')
  let clientSecret = $state('')
  let gateway = $state('')
  let enterpriseDomain = $state('')

  const current = $derived(
    (list.current ?? []).filter((credential) => credential.status !== 'revoked'),
  )
  const readable = $derived(list.current !== undefined && !list.error)
  const entry = $derived(catalog.current?.providers.find((item) => item.id === provider))
  const providerCredential = $derived(
    current.find((credential) => credential.provider === provider),
  )

  // Only the fields shown for this provider are checked and sent, so a value typed
  // under another provider can neither block this sign-in nor reach the server.
  const usesClient = $derived(entry?.oauth?.flow === 'client')
  const usesGateway = $derived(!usesClient && provider === 'radius')
  const clientIdError = $derived(usesClient ? issueOf(LoginOption, clientId) : undefined)
  const clientSecretError = $derived(usesClient ? issueOf(LoginOption, clientSecret) : undefined)
  const gatewayError = $derived(usesGateway ? issueOf(LoginOption, gateway) : undefined)
  const usesDomain = $derived(provider === 'github-copilot')
  const domainError = $derived(usesDomain ? issueOf(LoginOption, enterpriseDomain) : undefined)
  const loginOptions = $derived({
    ...(usesClient && { clientId, clientSecret }),
    ...(usesGateway && { gateway }),
    ...(usesDomain && { enterpriseDomain }),
  })
  const loginBlocked = $derived(
    (usesClient && (!clientId.trim() || !clientSecret.trim())) ||
      clientIdError !== undefined ||
      clientSecretError !== undefined ||
      gatewayError !== undefined ||
      domainError !== undefined,
  )
</script>

<div class="@container flex w-full max-w-full min-w-0 flex-col gap-8">
  <ProviderSummary
    {provider}
    {entry}
    {readable}
    credential={providerCredential}
    isDefault={catalog.current?.defaultProvider === provider}
  />

  {#if providerCredential?.status === 'needs_reauth'}
    <Callout.Root variant="destructive">
      <Callout.Title>{entry?.name ?? provider} は再ログインが必要です</Callout.Title>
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

  {#if !catalog.current && !catalog.error}
    <Loading label="プロバイダーを読み込んでいます…" onretry={() => readAgain(catalog)} />
  {/if}

  {#if entry?.apiKey || (catalog.current && !entry)}
    <Section.Root>
      <Section.Header>
        <Section.Title>API キー</Section.Title>
      </Section.Header>
      <Section.Content>
        <ApiKeyForm
          {provider}
          providerLabel={(id) => entry?.name ?? id}
          credentials={current}
          {readable}
          {registrationId}
          {onsettled}
        />
      </Section.Content>
    </Section.Root>
  {/if}

  {#if entry?.oauth}
    {#if usesClient}
      <div class="grid gap-4 @lg:grid-cols-2">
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
    {:else if usesDomain}
      <Field.Root invalid={domainError !== undefined}>
        <Field.Label>Enterprise ドメイン（任意）</Field.Label>
        <Input bind:value={enterpriseDomain} placeholder="company.ghe.com" autocomplete="off" />
        <Field.Description>個人で使う場合は空欄のままログインできます。</Field.Description>
        <Field.Error message={domainError} />
      </Field.Root>
    {/if}
    <SubscriptionLogin
      {provider}
      providerName={entry.name}
      {session}
      {readable}
      {onsettled}
      blocked={loginBlocked}
      secondary={entry.apiKey}
      current={providerCredential}
      options={loginOptions}
    />
  {/if}

  {#if entry?.searchModels}
    <Section.Root>
      <Section.Header>
        <Section.Title>詳細設定</Section.Title>
      </Section.Header>
      <Section.Content>
        {#key provider}
          <SearchModelField
            {provider}
            models={entry.searchModels}
            current={entry.searchModel ?? null}
          />
        {/key}
      </Section.Content>
    </Section.Root>
  {/if}
</div>
