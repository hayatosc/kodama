<script lang="ts">
  import { resolve } from '$app/paths'
  import { settingsHash } from '#shared/lib/settings-route.js'
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { adminAgents, moveAgent } from '../api/settings.remote.js'
  import {
    LIFECYCLE_WORDS,
    MOVE_WORDS,
    confirms,
    formatTime,
    movesOf,
    type LifecycleMove,
  } from '../model/admin.js'
  import { report } from '../model/feedback.js'
  import { registryReads } from '../model/settings-reads.js'
  import ReadFailed from './ReadFailed.svelte'
  import type { AgentSummary } from '@kodama/agents/protocol'

  let {
    onopen,
    oncommitted,
  }: {
    /** An agent's name was chosen, to show its details. */
    onopen: (agentId: string) => void
    oncommitted: (agentId: string) => Promise<void>
  } = $props()

  const agents = adminAgents()

  function move(agent: AgentSummary, action: LifecycleMove): Promise<unknown> {
    return report(
      {
        done: `${agent.displayName} を${MOVE_WORDS[action]}しました`,
        failed: `${agent.displayName} を${MOVE_WORDS[action]}できませんでした`,
      },
      () => moveAgent({ agentId: agent.agentId, action }),
      () => oncommitted(agent.agentId),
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
  {#if agents.error}
    <ReadFailed
      title="エージェントを読み込めませんでした"
      error={agents.error}
      onretry={() => registryReads.refresh()}
    />
  {/if}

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
            <!-- A link, so it also opens in a new tab; a plain click stays in this dialog. -->
            <a
              class="font-semibold underline-offset-4 hover:underline"
              href={resolve(`/${settingsHash({ section: 'agents', agentId: agent.agentId })}`)}
              onclick={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return
                event.preventDefault()
                onopen(agent.agentId)
              }}
            >
              {agent.displayName}
            </a>
            {@const note = [agent.slug, agent.kind === 'dedicated' ? 'システム' : undefined]
              .filter((part) => part !== undefined && part !== null)
              .join('・')}
            {#if note}
              <div class="mono-xs text-muted-foreground">{note}</div>
            {/if}
          </Table.Cell>
          <Table.Cell>
            <Badge variant={statusVariant(agent)}>{LIFECYCLE_WORDS[agent.status]}</Badge>
            {#if agent.purgeAfter}
              <div class="text-xs text-muted-foreground">{formatTime(agent.purgeAfter)} に削除</div>
            {/if}
          </Table.Cell>
          <Table.Cell class="text-end whitespace-nowrap tabular-nums">
            {agent.appliedVersion} / {agent.desiredVersion}{agent.pending ? '（適用待ち）' : ''}
          </Table.Cell>
          <Table.Cell class="whitespace-nowrap text-muted-foreground tabular-nums"
            >{formatTime(agent.updatedAt)}</Table.Cell
          >
          <Table.Cell>
            <div class="flex justify-end gap-2">
              {#each movesOf(agent, agents.current) as action (action)}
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
                            ? '実行中の処理をすべて止め、7日後に設定・記憶・履歴・ファイルを削除します。'
                            : '実行を止めます。履歴・記憶・設定は残り、あとで復元できます。'}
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
