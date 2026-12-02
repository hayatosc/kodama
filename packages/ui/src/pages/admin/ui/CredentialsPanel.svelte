<script lang="ts">
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Card from '#shared/ui/card/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as Select from '#shared/ui/select/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import {
    adminAgents,
    assignCredential,
    credentialCoverage,
    credentials,
    registerCredential,
    revokeCredential,
  } from '../api/admin.remote.js'
  import {
    CREDENTIAL_STATUS_WORDS,
    formatTime,
    reauthCommand,
    SLUG_PATTERN,
  } from '../model/admin.js'
  import { report } from '../model/feedback.js'
  import type { CredentialMetadata } from '@kodama/agents/protocol'

  const list = credentials()
  const agents = adminAgents()

  let provider = $state('openai')
  let secret = $state('')
  let registering = $state(false)
  /** The agent chosen in each credential's row for assigning. */
  let target: Record<string, string> = $state({})
  /** The credential whose revocation is being confirmed, to read its coverage. */
  let revoking: string | undefined = $state()

  const assignable = $derived(
    (agents.current ?? []).filter(
      (agent) => agent.status !== 'deleting' && agent.status !== 'deleted',
    ),
  )
  const names = $derived(new Map((agents.current ?? []).map((a) => [a.agentId, a.displayName])))
  const needsReauth = $derived((list.current ?? []).filter((c) => c.status === 'needs_reauth'))
  const coverage = $derived(revoking ? credentialCoverage(revoking) : undefined)

  async function register(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    registering = true
    const done = await report(
      { done: '認証情報を登録しました', failed: '認証情報を登録できませんでした' },
      () => registerCredential({ provider, secret }),
    )
    registering = false
    // The key leaves the page once it is stored; it is never shown again.
    if (done) secret = ''
  }

  function assign(credential: CredentialMetadata, unassign: boolean): Promise<unknown> {
    const agentId = target[credential.credentialId] ?? assignable[0]?.agentId
    if (!agentId) return Promise.resolve()
    const name = names.get(agentId) ?? agentId
    return report(
      {
        done: unassign ? `${name} から外しました` : `${name} に割り当てました`,
        failed: unassign ? `${name} から外せませんでした` : `${name} に割り当てられませんでした`,
      },
      () => assignCredential({ credentialId: credential.credentialId, agentId, unassign }),
    )
  }
</script>

<div class="flex flex-col gap-6">
  {#each needsReauth as credential (credential.credentialId)}
    <Callout.Root variant="destructive">
      <Callout.Title>
        {credential.provider} の認証情報（…{credential.last4}）は再ログインが必要です
      </Callout.Title>
      <Callout.Description>
        CLI でログインし直し、表示された新しい ID を使っていたエージェントに割り当ててください：
        <code class="mono-sm">{reauthCommand(credential)}</code>
      </Callout.Description>
    </Callout.Root>
  {/each}

  <Card.Root>
    <Card.Header>
      <Card.Title>API キーを登録</Card.Title>
      <Card.Description>
        キーは暗号化して保存され、二度と表示されません。ChatGPT のサブスクリプションは CLI の
        <code class="mono-sm">pnpm agent credentials login --provider openai</code> で登録します。
      </Card.Description>
    </Card.Header>
    <Card.Content>
      <form class="grid gap-4 sm:grid-cols-[12rem_1fr_auto] sm:items-end" onsubmit={register}>
        <Field.Root>
          <Field.Label>提供元</Field.Label>
          <Input name="provider" bind:value={provider} required pattern={SLUG_PATTERN} />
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
          />
        </Field.Root>
        <Button type="submit" disabled={registering || secret.trim().length < 8}>登録</Button>
      </form>
    </Card.Content>
  </Card.Root>

  <Table.Root label="認証情報">
    <Table.Header>
      <Table.Row>
        <Table.Head>提供元</Table.Head>
        <Table.Head>種類</Table.Head>
        <Table.Head>状態</Table.Head>
        <Table.Head>最後の利用</Table.Head>
        <Table.Head>有効期限</Table.Head>
        <Table.Head class="text-end">割り当て</Table.Head>
        <Table.Head class="text-end">失効</Table.Head>
      </Table.Row>
    </Table.Header>
    <Table.Body>
      {#each list.current ?? [] as credential (credential.credentialId)}
        <Table.Row>
          <Table.Cell>
            <div class="font-semibold">{credential.provider}</div>
            <div class="mono-xs text-muted-foreground">…{credential.last4}</div>
          </Table.Cell>
          <Table.Cell
            >{credential.kind === 'oauth_subscription'
              ? 'サブスクリプション'
              : 'API キー'}</Table.Cell
          >
          <Table.Cell>
            <Badge variant={credential.status === 'active' ? 'live' : 'destructive'}>
              {CREDENTIAL_STATUS_WORDS[credential.status]}
            </Badge>
            {#if credential.refreshFailures > 0}
              <div class="text-xs text-muted-foreground">
                更新の失敗 {credential.refreshFailures} 回
              </div>
            {/if}
          </Table.Cell>
          <Table.Cell class="tabular-nums">{formatTime(credential.lastUsedAt)}</Table.Cell>
          <Table.Cell class="tabular-nums">{formatTime(credential.expiresAt)}</Table.Cell>
          <Table.Cell>
            {#if credential.status === 'active' && assignable.length > 0}
              <div class="flex items-center justify-end gap-2">
                <Select.Root
                  aria-label="エージェント"
                  value={target[credential.credentialId] ?? assignable[0]?.agentId ?? ''}
                  onchange={(event) =>
                    (target[credential.credentialId] = event.currentTarget.value)}
                >
                  {#each assignable as agent (agent.agentId)}
                    <Select.Item value={agent.agentId}>{agent.displayName}</Select.Item>
                  {/each}
                </Select.Root>
                <Button
                  size="sm"
                  variant="secondary"
                  onclick={() => void assign(credential, false)}
                >
                  割り当て
                </Button>
                <Button size="sm" variant="ghost" onclick={() => void assign(credential, true)}>
                  外す
                </Button>
              </div>
            {/if}
          </Table.Cell>
          <Table.Cell class="text-end">
            {#if credential.status !== 'revoked'}
              <AlertDialog.Root>
                <AlertDialog.Trigger onclick={() => (revoking = credential.credentialId)}>
                  失効
                </AlertDialog.Trigger>
                <AlertDialog.Content>
                  <AlertDialog.Header>
                    <AlertDialog.Title>
                      {credential.provider}（…{credential.last4}）を失効させますか？
                    </AlertDialog.Title>
                    <AlertDialog.Description>
                      {#if coverage?.current && coverage.current.credential.credentialId === credential.credentialId}
                        {coverage.current.references.length > 0
                          ? `選んでいるエージェントは止まります：${coverage.current.references
                              .map((ref) => names.get(ref.agentId) ?? ref.agentId)
                              .join('、')}。`
                          : 'これを選んでいるエージェントはありません。'}
                      {:else}
                        影響するエージェントを確かめています…
                      {/if}
                      暗号化したキーは消え、元に戻せません。
                    </AlertDialog.Description>
                  </AlertDialog.Header>
                  <AlertDialog.Footer>
                    <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
                    <AlertDialog.Action
                      onclick={() =>
                        void report(
                          { done: '失効させました', failed: '失効させられませんでした' },
                          () => revokeCredential(credential.credentialId),
                        )}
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
</div>
