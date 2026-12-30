<script lang="ts">
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import Search from '@lucide/svelte/icons/search'
  import X from '@lucide/svelte/icons/x'
  import { adminAgents } from '#features/manage-agent/api/agent-management.remote.js'
  import { AgentCreateMenu, reportMove } from '#features/manage-agent/index.js'
  import { settingsHash } from '#shared/config/settings-route.js'
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import { Input } from '#shared/ui/input/index.js'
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
  const rows = $derived(agents.current ?? [])
  const refreshing = $derived(registryReads.pending())
  let query = $state('')
  const needle = $derived(query.trim().toLocaleLowerCase())
  const visibleRows = $derived(
    needle === ''
      ? rows
      : rows.filter((agent) =>
          [agent.displayName, agent.slug ?? '', LIFECYCLE_WORDS[agent.status]].some((value) =>
            value.toLocaleLowerCase().includes(needle),
          ),
        ),
  )

  async function created(agent: AgentSummary): Promise<void> {
    await onchanged(agent.agentId)
    onopen(agent.agentId)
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

  <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
    <div class="relative min-w-0 flex-1 sm:max-w-xs">
      <Search
        class="pointer-events-none absolute inset-s-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
        strokeWidth={1.75}
      />
      <Input
        type="search"
        class="bg-background px-8"
        placeholder="エージェントを検索"
        aria-label="エージェント一覧を検索"
        bind:value={query}
        onkeydown={(event) => {
          if (event.key === 'Escape') query = ''
        }}
      />
      {#if query}
        <button
          type="button"
          class="absolute inset-e-1 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 pointer-coarse:size-10"
          aria-label="エージェント検索をクリア"
          onclick={() => (query = '')}
        >
          <X class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
        </button>
      {/if}
    </div>
    <AgentCreateMenu variant="button" oncreated={created} />
  </div>

  {#if !agents.error && (rows.length > 0 || (agents.current && !refreshing))}
    <Table.Root label="エージェント一覧" class="@max-sm:block" aria-busy={refreshing}>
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
        {#if visibleRows.length === 0}
          <Table.Row
            class="@max-sm:block @max-sm:rounded-xl @max-sm:border @max-sm:p-4 @max-sm:hover:bg-transparent"
          >
            <Table.Cell
              colspan={5}
              class="text-center text-muted-foreground @max-sm:block @max-sm:border-0 @max-sm:p-0"
            >
              {needle === ''
                ? 'エージェントはまだいません。'
                : '一致するエージェントはありません。'}
            </Table.Cell>
          </Table.Row>
        {/if}
        {#each visibleRows as agent (agent.agentId)}
          <Table.Row
            class="@max-sm:mb-3 @max-sm:grid @max-sm:grid-cols-[minmax(0,1fr)_auto] @max-sm:gap-x-3 @max-sm:gap-y-1 @max-sm:rounded-xl @max-sm:border @max-sm:p-3 @max-sm:hover:bg-transparent"
          >
            <Table.Cell
              class="@max-sm:col-start-1 @max-sm:row-start-1 @max-sm:min-w-0 @max-sm:border-0 @max-sm:p-0"
            >
              <a
                class="font-semibold underline-offset-4 hover:underline"
                href={
                  page.route.id === '/(workspace)/agents/[id]' && page.params.id
                    ? resolve(
                        `/(workspace)/agents/[id]${settingsHash({ section: 'agents', agentId: agent.agentId })}`,
                        { id: page.params.id },
                      )
                    : resolve(settingsHash({ section: 'agents', agentId: agent.agentId }))
                }
                onclick={(event) => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return
                  event.preventDefault()
                  onopen(agent.agentId)
                }}
              >
                {agent.displayName}
              </a>
              {#if agent.slug}
                <div class="mono-xs text-muted-foreground">{agent.slug}</div>
              {/if}
            </Table.Cell>
            <Table.Cell
              class="@max-sm:col-start-2 @max-sm:row-start-1 @max-sm:justify-self-end @max-sm:border-0 @max-sm:p-0 @max-sm:text-end"
            >
              <Badge variant={statusVariant(agent)}>{LIFECYCLE_WORDS[agent.status]}</Badge>
              {#if agent.purgeAfter}
                <div class="text-xs text-muted-foreground">
                  {formatTime(agent.purgeAfter)} に削除
                </div>
              {/if}
            </Table.Cell>
            <Table.Cell
              class="text-end whitespace-nowrap @max-sm:col-span-2 @max-sm:border-0 @max-sm:p-0 @max-sm:text-start"
            >
              <span class="hidden text-muted-foreground @max-sm:inline">設定</span>
              <Badge variant={agent.pending ? 'running' : 'neutral'}>
                {agent.pending ? '適用待ち' : '適用済み'}
              </Badge>
            </Table.Cell>
            <Table.Cell
              class="whitespace-nowrap text-muted-foreground tabular-nums @max-sm:col-span-2 @max-sm:border-0 @max-sm:p-0 @max-sm:text-start"
            >
              <span class="hidden @max-sm:inline">更新</span>{formatTime(agent.updatedAt)}
            </Table.Cell>
            <Table.Cell class="@max-sm:col-span-2 @max-sm:border-0 @max-sm:p-0 @max-sm:pt-1">
              <div class="flex justify-end gap-2 @max-sm:flex-wrap @max-sm:justify-start">
                {#each movesOf(agent, rows) as action (action)}
                  {#if confirms(action)}
                    <AlertDialog.Root>
                      <AlertDialog.Trigger variant="ghost" size="sm">
                        {MOVE_WORDS[action]}
                      </AlertDialog.Trigger>
                      <AlertDialog.Content>
                        <AlertDialog.Header>
                          <AlertDialog.Title>
                            {agent.displayName} を{MOVE_WORDS[action]}しますか？
                          </AlertDialog.Title>
                          <AlertDialog.Description>
                            {MOVE_CONFIRMATION[action]}
                          </AlertDialog.Description>
                        </AlertDialog.Header>
                        <AlertDialog.Footer>
                          <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
                          <AlertDialog.Action
                            variant={action === 'delete' ? 'destructive' : 'primary'}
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
                      variant="ghost"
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
  {:else if !agents.error}
    <p role="status" class="text-sm text-muted-foreground">読み込み中…</p>
  {/if}
</div>
