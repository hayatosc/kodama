<script lang="ts">
  import { resolve } from '$app/paths'
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Card from '#shared/ui/card/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as Select from '#shared/ui/select/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { adminAgents, createAgent, credentials, moveAgent } from '../api/admin.remote.js'
  import {
    LIFECYCLE_WORDS,
    MOVE_WORDS,
    confirms,
    defaultCredentials,
    formatTime,
    movesOf,
    type LifecycleMove,
    SLUG_PATTERN,
  } from '../model/admin.js'
  import { report } from '../model/feedback.js'
  import type { AgentSummary } from '@kodama/agents/protocol'

  const agents = adminAgents()
  const registered = credentials()

  let displayName = $state('')
  let slug = $state('')
  /** The credential chosen for each provider; the newest active one unless the operator picks. */
  let chosen: Record<string, string> = $state({})
  let creating = $state(false)

  const providers = $derived([
    ...new Set(
      (registered.current ?? []).filter((c) => c.status === 'active').map((c) => c.provider),
    ),
  ])
  const defaults = $derived(defaultCredentials(registered.current ?? []))

  async function create(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    creating = true
    const selection = { ...defaults, ...chosen }
    const created = await report(
      { done: 'エージェントを作りました', failed: 'エージェントを作れませんでした' },
      () =>
        createAgent({
          displayName,
          ...(slug.trim() ? { slug: slug.trim() } : {}),
          credentials: selection,
        }),
    )
    creating = false
    if (created) {
      displayName = ''
      slug = ''
    }
  }

  function move(agent: AgentSummary, action: LifecycleMove): Promise<unknown> {
    return report(
      {
        done: `${agent.displayName}: ${MOVE_WORDS[action]}しました`,
        failed: `${agent.displayName}: ${MOVE_WORDS[action]}できませんでした`,
      },
      () => moveAgent({ agentId: agent.agentId, action }),
    )
  }

  const statusVariant = (agent: AgentSummary) =>
    agent.status === 'active'
      ? 'live'
      : agent.status === 'deleting' || agent.status === 'deleted'
        ? 'destructive'
        : 'neutral'
</script>

<div class="flex flex-col gap-6">
  <Card.Root id="new-agent">
    <Card.Header>
      <Card.Title>新しいエージェント</Card.Title>
      <Card.Description>
        UUID はサーバーが割り当てます。モデルの提供元ごとに使う認証情報を選んでください。
      </Card.Description>
    </Card.Header>
    <Card.Content>
      <form class="grid gap-4 sm:grid-cols-2" onsubmit={create}>
        <Field.Root>
          <Field.Label>名前</Field.Label>
          <Input name="displayName" bind:value={displayName} required maxlength={100} />
        </Field.Root>
        <Field.Root>
          <Field.Label>スラッグ</Field.Label>
          <Input name="slug" bind:value={slug} pattern={SLUG_PATTERN} />
          <Field.Description>英小文字で始まる短い別名。省略できます</Field.Description>
        </Field.Root>
        {#each providers as provider (provider)}
          <Field.Root>
            <Field.Label>{provider} の認証情報</Field.Label>
            <Select.Root
              name={`credential-${provider}`}
              value={chosen[provider] ?? defaults[provider] ?? ''}
              onchange={(event) => (chosen[provider] = event.currentTarget.value)}
            >
              {#each (registered.current ?? []).filter((c) => c.provider === provider && c.status === 'active') as credential (credential.credentialId)}
                <Select.Item value={credential.credentialId}>
                  …{credential.last4}（{formatTime(credential.createdAt)}）
                </Select.Item>
              {/each}
            </Select.Root>
          </Field.Root>
        {/each}
        <div class="sm:col-span-2">
          <Button type="submit" disabled={creating || displayName.trim() === ''}>作成</Button>
        </div>
      </form>
    </Card.Content>
  </Card.Root>

  <Table.Root label="エージェント">
    <Table.Header>
      <Table.Row>
        <Table.Head>名前</Table.Head>
        <Table.Head>状態</Table.Head>
        <Table.Head class="text-end">設定</Table.Head>
        <Table.Head>更新</Table.Head>
        <Table.Head class="text-end">操作</Table.Head>
      </Table.Row>
    </Table.Header>
    <Table.Body>
      {#each agents.current ?? [] as agent (agent.agentId)}
        <Table.Row>
          <Table.Cell>
            <a
              class="font-semibold underline-offset-4 hover:underline"
              href={resolve('/admin/agents/[agentId]', { agentId: agent.agentId })}
            >
              {agent.displayName}
            </a>
            <div class="mono-xs text-muted-foreground">
              {agent.slug ?? agent.agentId.slice(0, 8)}{agent.kind === 'dedicated'
                ? '・システム'
                : ''}
            </div>
          </Table.Cell>
          <Table.Cell>
            <Badge variant={statusVariant(agent)}>{LIFECYCLE_WORDS[agent.status]}</Badge>
            {#if agent.purgeAfter}
              <div class="text-xs text-muted-foreground">{formatTime(agent.purgeAfter)} に消去</div>
            {/if}
          </Table.Cell>
          <Table.Cell class="text-end tabular-nums">
            {agent.appliedVersion} / {agent.desiredVersion}{agent.pending ? '（適用待ち）' : ''}
          </Table.Cell>
          <Table.Cell class="text-muted-foreground tabular-nums"
            >{formatTime(agent.updatedAt)}</Table.Cell
          >
          <Table.Cell>
            <div class="flex justify-end gap-2">
              {#each movesOf(agent) as action (action)}
                {#if confirms(action)}
                  <AlertDialog.Root>
                    <AlertDialog.Trigger>{MOVE_WORDS[action]}</AlertDialog.Trigger>
                    <AlertDialog.Content>
                      <AlertDialog.Header>
                        <AlertDialog.Title
                          >{agent.displayName} を{MOVE_WORDS[action]}しますか？</AlertDialog.Title
                        >
                        <AlertDialog.Description>
                          {action === 'delete'
                            ? 'すぐにすべての実行を止め、7日後に設定・記憶・履歴・ファイルを消去します。UUID は二度と使われません。'
                            : '実行を止めます。履歴と記憶と設定は残り、復元できます。'}
                        </AlertDialog.Description>
                      </AlertDialog.Header>
                      <AlertDialog.Footer>
                        <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
                        <AlertDialog.Action onclick={() => void move(agent, action)}>
                          {MOVE_WORDS[action]}
                        </AlertDialog.Action>
                      </AlertDialog.Footer>
                    </AlertDialog.Content>
                  </AlertDialog.Root>
                {:else}
                  <Button size="sm" variant="secondary" onclick={() => void move(agent, action)}>
                    {MOVE_WORDS[action]}
                  </Button>
                {/if}
              {/each}
            </div>
          </Table.Cell>
        </Table.Row>
      {/each}
    </Table.Body>
  </Table.Root>
</div>
