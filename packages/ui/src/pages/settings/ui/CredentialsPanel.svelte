<script lang="ts">
  import { reasonOf } from '#shared/lib/failure.js'
  import { readAgain } from '#shared/lib/read-again.js'
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Card from '#shared/ui/card/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as Select from '#shared/ui/select/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import {
    adminAgents,
    assignCredential,
    credentialCoverage,
    credentials,
    registerCredential,
    revokeCredential,
  } from '../api/settings.remote.js'
  import {
    CREDENTIAL_STATUS_WORDS,
    credentialActions,
    credentialTargets,
    currentChoice,
    formatTime,
    PROVIDER_PATTERN,
    requestIds,
    type RevokeImpact,
  } from '../model/admin.js'
  import { report } from '../model/feedback.js'
  import { createRevokeReview } from '../model/revoke.svelte.js'
  import ReadFailed from './ReadFailed.svelte'
  import SubscriptionLogin from './SubscriptionLogin.svelte'
  import type { CredentialMetadata } from '@kodama/agents/protocol'

  const list = credentials()
  const agents = adminAgents()
  const registrations = requestIds()

  let provider = $state('openai')
  let secret = $state('')
  let registering = $state(false)
  /** The agent chosen in each credential's row for assigning or unassigning. */
  let target: Record<string, string> = $state({})
  // Each read is fresh, so the dialog never confirms against a cached answer.
  const review = createRevokeReview({
    coverage: async (credentialId) => {
      const read = credentialCoverage(credentialId)
      await read.refresh()
      if (!read.current) throw new Error('No coverage was read')
      return read.current
    },
    agents: async () => {
      await agents.refresh()
      if (!agents.current) throw new Error('No agent list was read')
      return agents.current
    },
  })
  let revokingNow = $state(false)
  let login: SubscriptionLogin | undefined = $state()

  const assignable = $derived(
    agents.current?.filter((agent) => agent.status !== 'deleting' && agent.status !== 'deleted'),
  )
  const names = $derived(new Map((agents.current ?? []).map((a) => [a.agentId, a.displayName])))
  const needsReauth = $derived((list.current ?? []).filter((c) => c.status === 'needs_reauth'))
  const coverage = $derived(
    review.credentialId ? credentialCoverage(review.credentialId) : undefined,
  )

  function nameList(ids: readonly string[]): string {
    return ids.map((id) => names.get(id) ?? id).join('、')
  }

  async function register(
    event: SubmitEvent & { currentTarget: EventTarget & HTMLFormElement },
  ): Promise<void> {
    event.preventDefault()
    const form = event.currentTarget
    registering = true
    try {
      const inputs = { provider, secret }
      const done = await report(
        { done: '認証情報を登録しました', failed: '認証情報を登録できませんでした' },
        () => registerCredential({ requestId: registrations.for(inputs), ...inputs }),
      )
      if (done) {
        registrations.done()
        // The key leaves the page once it is stored; it is never shown again. Only a form reset
        // clears :user-invalid, which would otherwise outline the emptied field as an error. The
        // provider resets to its `defaultValue`, the one just used.
        form.reset()
        secret = ''
      }
    } finally {
      registering = false
    }
  }

  function assign(
    credential: CredentialMetadata,
    agentId: string | undefined,
    unassign: boolean,
  ): Promise<unknown> {
    if (!agentId) return Promise.resolve()
    const name = names.get(agentId) ?? agentId
    return report(
      {
        done: unassign ? `${name} への割り当てを解除しました` : `${name} に割り当てました`,
        failed: unassign
          ? `${name} への割り当てを解除できませんでした`
          : `${name} に割り当てられませんでした`,
      },
      () => assignCredential({ credentialId: credential.credentialId, agentId, unassign }),
    )
  }

  async function revoke(credential: CredentialMetadata, impact: RevokeImpact): Promise<void> {
    revokingNow = true
    try {
      await revokeCredential({
        credentialId: credential.credentialId,
        reviewed: impact.reviewed,
      })
      toast('失効させました', { variant: 'success', duration: 4000 })
    } catch (error) {
      if (reasonOf(error).startsWith('credential_conflict:')) {
        toast('割り当てか設定が変更されたため、失効を中止しました', {
          description: 'もう一度「失効」を開き、影響するエージェントを確認してください。',
          variant: 'destructive',
        })
        return
      }
      // A later step can fail after the key is erased; the list tells which happened.
      const now = await list.refresh().then(
        () => list.current?.find((c) => c.credentialId === credential.credentialId),
        () => undefined,
      )
      if (now === undefined)
        toast('失効したか確認できませんでした', {
          description: `${reasonOf(error)}。一覧を再読み込みして状態を確認してください。`,
          variant: 'destructive',
        })
      else if (now.status === 'revoked')
        toast('失効させましたが、一部の後処理に失敗しました', {
          description: reasonOf(error),
          variant: 'destructive',
        })
      else toast('失効できませんでした', { description: reasonOf(error), variant: 'destructive' })
    } finally {
      revokingNow = false
    }
  }
</script>

<div class="flex flex-col gap-6">
  {#each needsReauth as credential (credential.credentialId)}
    <Callout.Root variant="destructive">
      <Callout.Title>
        {credential.provider} の認証情報（…{credential.last4}）は再ログインが必要です
      </Callout.Title>
      {#if credential.provider === 'openai'}
        <Callout.Description>
          <Button size="sm" variant="secondary" onclick={() => void login?.begin(credential)}>
            再ログイン
          </Button>
        </Callout.Description>
      {/if}
    </Callout.Root>
  {/each}

  <SubscriptionLogin bind:this={login} {names} />

  <Card.Root>
    <Card.Header>
      <Card.Title>API キーを登録</Card.Title>
    </Card.Header>
    <Card.Content>
      <form class="grid gap-4 sm:grid-cols-[12rem_1fr_auto] sm:items-end" onsubmit={register}>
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
        <Button type="submit" disabled={registering || secret.trim().length < 8}>登録</Button>
      </form>
    </Card.Content>
  </Card.Root>

  {#if list.error}
    <ReadFailed
      title="認証情報を読み込めませんでした"
      error={list.error}
      onretry={() => readAgain(list)}
    />
  {/if}
  {#if agents.error}
    <ReadFailed
      title="エージェントを読み込めませんでした"
      error={agents.error}
      onretry={() => readAgain(agents)}
    />
  {/if}

  <Table.Root label="認証情報">
    <Table.Header>
      <Table.Row>
        <Table.Head>提供元</Table.Head>
        <Table.Head>状態</Table.Head>
        <Table.Head>最後の利用</Table.Head>
        <Table.Head>有効期限</Table.Head>
        <Table.Head class="text-end">割り当て</Table.Head>
        <Table.Head class="text-end">失効</Table.Head>
      </Table.Row>
    </Table.Header>
    <Table.Body>
      {#each list.current ?? [] as credential (credential.credentialId)}
        {@const actions = credentialActions(credential.status)}
        {@const holders = actions.assign ? undefined : credentialCoverage(credential.credentialId)}
        {@const targets = credentialTargets(assignable, actions.assign, holders?.current)}
        {@const chosen = currentChoice(
          (targets ?? []).map((agent) => agent.agentId),
          target[credential.credentialId],
        )}
        <Table.Row>
          <Table.Cell>
            <div class="font-semibold">{credential.provider}</div>
            <div class="text-xs whitespace-nowrap text-muted-foreground">
              {credential.kind === 'oauth_subscription' ? 'サブスクリプション' : 'API キー'}
              <span class="mono-xs">…{credential.last4}</span>
            </div>
          </Table.Cell>
          <Table.Cell>
            <Badge variant={actions.assign ? 'live' : 'destructive'}>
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
          <Table.Cell>
            {#if actions.unassign}
              {#if targets === undefined && holders?.error}
                <div class="flex items-center justify-end gap-2">
                  <span class="text-xs text-destructive" title={reasonOf(holders.error)}>
                    割り当て先を読み込めませんでした
                  </span>
                  <Button size="sm" variant="ghost" onclick={() => readAgain(holders)}>
                    再読み込み
                  </Button>
                </div>
              {:else if targets === undefined && agents.error}
                <div class="text-end text-xs text-muted-foreground">表示できません</div>
              {:else if targets === undefined}
                <div class="text-end text-xs text-muted-foreground">読み込み中…</div>
              {:else if targets.length === 0}
                <div class="text-end text-xs text-muted-foreground">割り当て先なし</div>
              {:else}
                <div class="flex items-center justify-end gap-2">
                  <Select.Root
                    size="sm"
                    class="shrink-0"
                    aria-label="エージェント"
                    value={chosen ?? ''}
                    onchange={(event) =>
                      (target[credential.credentialId] = event.currentTarget.value)}
                  >
                    {#if chosen === undefined}
                      <Select.Item value="" disabled>選択してください</Select.Item>
                    {/if}
                    {#each targets as agent (agent.agentId)}
                      <Select.Item value={agent.agentId}>{agent.displayName}</Select.Item>
                    {/each}
                  </Select.Root>
                  {#if actions.assign}
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={chosen === undefined}
                      onclick={() => void assign(credential, chosen, false)}
                    >
                      割り当て
                    </Button>
                  {/if}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={chosen === undefined}
                    onclick={() => void assign(credential, chosen, true)}
                  >
                    解除
                  </Button>
                </div>
              {/if}
            {/if}
          </Table.Cell>
          <Table.Cell class="text-end">
            {#if actions.revoke}
              <AlertDialog.Root
                bind:open={
                  () => review.credentialId === credential.credentialId,
                  (next) => (next ? void review.open(credential.credentialId) : review.close())
                }
              >
                <AlertDialog.Trigger>失効</AlertDialog.Trigger>
                <AlertDialog.Content>
                  <AlertDialog.Header>
                    <AlertDialog.Title>
                      {credential.provider}（…{credential.last4}）を失効させますか？
                    </AlertDialog.Title>
                    <AlertDialog.Description>
                      {#if review.credentialId !== credential.credentialId}
                        影響するエージェントを確認しています…
                      {:else if coverage?.error}
                        影響するエージェントを確認できませんでした。
                      {:else if review.impact}
                        {@const impact = review.impact}
                        {impact.selecting.length > 0
                          ? `この認証情報を使用しているエージェントは停止します：${nameList(impact.selecting)}。`
                          : 'この認証情報を使用しているエージェントはありません。'}
                        {#if impact.maybe.length > 0}
                          {impact.pendingUnknown
                            ? 'エージェント一覧を読み込めなかったため、古い設定でこのキーを使用している可能性があるエージェント'
                            : '新しい設定がまだ適用されていないため、古い設定でこのキーを使用している可能性があるエージェント'}：{nameList(
                            impact.maybe,
                          )}。
                        {/if}
                      {:else}
                        影響するエージェントを確認しています…
                      {/if}
                      暗号化されたキーは削除され、元に戻せません。
                    </AlertDialog.Description>
                  </AlertDialog.Header>
                  {#if review.credentialId === credential.credentialId && coverage?.error}
                    <ReadFailed
                      title="影響を確認できませんでした"
                      error={coverage.error}
                      onretry={() => void review.open(credential.credentialId)}
                    />
                  {/if}
                  <AlertDialog.Footer>
                    <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
                    <AlertDialog.Action
                      variant="destructive"
                      disabled={revokingNow || review.impact === undefined}
                      onclick={() => {
                        const impact = review.impact
                        if (impact) void revoke(credential, impact)
                      }}
                    >
                      失効
                    </AlertDialog.Action>
                  </AlertDialog.Footer>
                </AlertDialog.Content>
              </AlertDialog.Root>
            {/if}
          </Table.Cell>
        </Table.Row>
      {/each}
    </Table.Body>
  </Table.Root>
  {#if list.current?.length === 0}
    <p class="text-sm text-muted-foreground">まだ登録されていません。</p>
  {/if}
</div>
