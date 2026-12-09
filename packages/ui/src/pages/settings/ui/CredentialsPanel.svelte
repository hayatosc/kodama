<script lang="ts">
  import { tick } from 'svelte'
  import { reasonOf } from '#shared/lib/failure.js'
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
  import type { CredentialMetadata } from '@kodama/agents/protocol'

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

  let provider = $state('openai')
  let secret = $state('')
  let registering = $state(false)
  const review = createRevokeReview({ coverage: readCoverage }, () => {
    void credentialReads.refresh().then(async () => {
      await tick()
      // This confirm dialog has no Toaster. Close it before the toast, or the toast is held for a
      // dialog that the row removal can discard without a close event.
      for (const dialog of document.querySelectorAll('dialog[role="alertdialog"]'))
        if (dialog instanceof HTMLDialogElement && dialog.open) dialog.close()
      toast('この認証情報はすでに失効しています', {
        description: '登録済みの認証情報をもう一度確認してください。',
      })
    })
  })
  let revokingNow = $state(false)
  let login: SubscriptionLogin | undefined = $state()

  /** Each provider's credential; a revoked one is no longer its provider's. */
  const current = $derived(
    (list.current ?? [])
      .filter((c) => c.status !== 'revoked')
      .toSorted((a, b) => a.provider.localeCompare(b.provider)),
  )
  const readable = $derived(list.current !== undefined && !list.error)
  const providerCredential = $derived(current.find((c) => c.provider === provider.trim()))
  const registerDisabled = $derived(!readable || registering || secret.trim().length < 8)
  const names = $derived(new Map((agents.current ?? []).map((a) => [a.agentId, a.displayName])))
  const needsReauth = $derived(current.filter((c) => c.status === 'needs_reauth'))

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
      // Only a confirmed registration clears the form and its retry identity.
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
        // A refused registration stored nothing, so its retry identity is not needed.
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
      // A later step can fail after the key is erased; the metadata confirms revocation, not cache cleanup.
      const now = await readCredentials().then(
        (rows) => rows.find((c) => c.credentialId === credential.credentialId),
        () => undefined,
      )
      if (now === undefined)
        toast('失効できたか分かりません', {
          description: reasonOf(error),
          variant: 'destructive',
        })
      else if (now.status === 'revoked') {
        toast('失効させましたが、後処理の完了を確認できませんでした', {
          description: reasonOf(error),
          variant: 'destructive',
        })
      } else toast('失効できませんでした', { description: reasonOf(error), variant: 'destructive' })
    } finally {
      onsettled()
      revokingNow = false
    }
  }
</script>

<div class="flex flex-col gap-6">
  {#each needsReauth as credential (credential.credentialId)}
    <Callout.Root variant="destructive">
      <Callout.Title>{credential.provider} は再ログインが必要です</Callout.Title>
      <Callout.Description>
        {#if credential.provider === 'openai'}
          <Button size="sm" variant="secondary" onclick={() => void login?.begin()}>
            再ログイン
          </Button>
        {:else}
          ローカル開発環境で <code class="mono-sm">{reauthCommand(credential)}</code>
          を実行してログインし直してください。デプロイした環境では、この画面からログインし直すことはできません。
        {/if}
      </Callout.Description>
    </Callout.Root>
  {/each}

  <p class="text-sm text-muted-foreground">
    認証情報は提供元ごとに 1 件だけ登録できます。API キーとサブスクリプションは併用できません。
  </p>
  <SubscriptionLogin
    {session}
    bind:this={login}
    {onsettled}
    {readable}
    current={current.find((c) => c.provider === 'openai')}
  />

  <Card.Root>
    <Card.Header>
      <Card.Title>API キーを登録</Card.Title>
    </Card.Header>
    <Card.Content>
      <CredentialRegistrationForm
        class="grid gap-4 sm:grid-cols-[12rem_1fr_auto] sm:items-end"
        current={providerCredential}
        disabled={registerDisabled}
        onregister={register}
      >
        <Field.Root>
          <Field.Label>提供元</Field.Label>
          <Input
            name="provider"
            bind:value={provider}
            defaultValue={provider}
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
        <Button type="submit" disabled={registerDisabled}
          >{providerCredential ? 'API キーで置き換える' : '登録'}</Button
        >
      </CredentialRegistrationForm>
    </Card.Content>
  </Card.Root>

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
            <div class="font-semibold">{credential.provider}</div>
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
                  <AlertDialog.Title>
                    {credential.provider} の認証情報を失効させますか？
                  </AlertDialog.Title>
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
