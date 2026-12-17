<script lang="ts">
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import { adminAgents } from '#features/manage-agent/api/agent-management.remote.js'
  import { reportMove } from '#features/manage-agent/index.js'
  import { settingsHash } from '#shared/config/settings-route.js'
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import {
    LIFECYCLE_WORDS,
    MOVE_CONFIRMATION,
    MOVE_WORDS,
    confirms,
    formatTime,
    movesOf,
  } from '../model/admin.js'
  import { registryReads } from '../model/settings-reads.js'
  import ReadFailed from './ReadFailed.svelte'
  import type { AgentSummary } from '@kodama/agents/protocol'

  let {
    onopen,
    onchanged,
  }: {
    onopen: (agentId: string) => void
    onchanged: (agentId: string) => Promise<void>
  } = $props()

  const agents = adminAgents()
  const rows = $derived(agents.error ? [] : (agents.current ?? []))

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

  <Table.Root label="エージェント一覧" class="@max-sm:block">
    <Table.Header class="@max-sm:hidden">
      <Table.Row>
        <Table.Head>名前</Table.Head>
        <Table.Head>状態</Table.Head>
        <Table.Head class="text-end">設定</Table.Head>
        <Table.Head>更新</Table.Head>
        <Table.Head class="text-end">操作</Table.Head>
      </Table.Row>
    </Table.Header>
    <Table.Body class="@max-sm:block">
      {#each rows as agent (agent.agentId)}
        <Table.Row
          class="@max-sm:mb-3 @max-sm:grid @max-sm:grid-cols-[minmax(0,1fr)_auto] @max-sm:gap-x-3 @max-sm:gap-y-1 @max-sm:rounded-xl @max-sm:border @max-sm:p-3 @max-sm:hover:bg-transparent"
        >
          <Table.Cell
            class="@max-sm:col-start-1 @max-sm:row-start-1 @max-sm:min-w-0 @max-sm:border-0 @max-sm:p-0"
          >
            <a
              class="font-semibold underline-offset-4 hover:underline"
              href={page.route.id === '/(workspace)/agents/[id]' && page.params.id
                ? resolve(
                    `/(workspace)/agents/[id]${settingsHash({ section: 'agents', agentId: agent.agentId })}`,
                    { id: page.params.id },
                  )
                : resolve(settingsHash({ section: 'agents', agentId: agent.agentId }))}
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
          <Table.Cell
            class="@max-sm:col-start-2 @max-sm:row-start-1 @max-sm:justify-self-end @max-sm:border-0 @max-sm:p-0 @max-sm:text-end"
          >
            <Badge variant={statusVariant(agent)}>{LIFECYCLE_WORDS[agent.status]}</Badge>
            {#if agent.purgeAfter}
              <div class="text-xs text-muted-foreground">{formatTime(agent.purgeAfter)} に削除</div>
            {/if}
          </Table.Cell>
          <Table.Cell
            class="text-end whitespace-nowrap tabular-nums @max-sm:col-span-2 @max-sm:border-0 @max-sm:p-0 @max-sm:text-start @max-sm:text-muted-foreground"
          >
            <span class="hidden @max-sm:inline">設定 </span>{agent.appliedVersion} / {agent.desiredVersion}{agent.pending
              ? '（適用待ち）'
              : ''}
          </Table.Cell>
          <Table.Cell
            class="whitespace-nowrap text-muted-foreground tabular-nums @max-sm:col-span-2 @max-sm:border-0 @max-sm:p-0 @max-sm:text-start"
          >
            <span class="hidden @max-sm:inline">更新 </span>{formatTime(agent.updatedAt)}
          </Table.Cell>
          <Table.Cell class="@max-sm:col-span-2 @max-sm:border-0 @max-sm:p-0 @max-sm:pt-1">
            <div class="flex justify-end gap-2 @max-sm:flex-wrap @max-sm:justify-start">
              {#each movesOf(agent, rows) as action (action)}
                {#if confirms(action)}
                  <AlertDialog.Root>
                    <AlertDialog.Trigger>{MOVE_WORDS[action]}</AlertDialog.Trigger>
                    <AlertDialog.Content>
                      <AlertDialog.Header>
                        <AlertDialog.Title
                          >{agent.displayName} を{MOVE_WORDS[action]}しますか？</AlertDialog.Title
                        >
                        <AlertDialog.Description>
                          {MOVE_CONFIRMATION[action]}
                        </AlertDialog.Description>
                      </AlertDialog.Header>
                      <AlertDialog.Footer>
                        <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
                        <AlertDialog.Action
                          onclick={() => void reportMove(agent, action, onchanged)}
                        >
                          {MOVE_WORDS[action]}
                        </AlertDialog.Action>
                      </AlertDialog.Footer>
                    </AlertDialog.Content>
                  </AlertDialog.Root>
                {:else}
                  <Button
                    size="sm"
                    variant="secondary"
                    onclick={() => void reportMove(agent, action, onchanged)}
                  >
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
