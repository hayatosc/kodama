<script lang="ts">
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import ChevronRight from '@lucide/svelte/icons/chevron-right'
  import { adminAgents } from '#features/manage-agent/api/agent-management.remote.js'
  import { AgentActions, AgentCreateMenu } from '#features/manage-agent/index.js'
  import { settingsHash } from '#shared/config/settings-route.js'
  import { searchKey } from '#shared/lib/search.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { SearchInput } from '#shared/ui/search-input/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { LIFECYCLE_WORDS, formatTime, orderedAgents } from '../model/admin.js'
  import { registryReads } from '../model/settings-reads.js'
  import ReadFailed from './ReadFailed.svelte'
  import type { ListNavigation } from '../model/list-navigation.svelte.js'
  import type { AgentSummary } from '@kodama/agents/protocol'

  let {
    lists,
    onopen,
    onchanged,
  }: {
    lists: ListNavigation
    onopen: (agentId: string) => void
    onchanged: (agentId: string) => Promise<void>
  } = $props()

  const agents = adminAgents()
  const rows = $derived(agents.error ? [] : orderedAgents(agents.current ?? []))
  const needle = $derived(searchKey(lists.filters.agents))
  const visibleRows = $derived(
    needle === ''
      ? rows
      : rows.filter((agent) =>
          [agent.displayName, LIFECYCLE_WORDS[agent.status]].some((value) =>
            searchKey(value).includes(needle),
          ),
        ),
  )

  async function created(agent: AgentSummary, action: 'open' | 'refresh'): Promise<void> {
    await onchanged(agent.agentId)
    if (action === 'open') onopen(agent.agentId)
  }

  const statusVariant = (agent: AgentSummary) =>
    agent.status === 'active'
      ? 'live'
      : agent.status === 'deleting' || agent.status === 'deleted'
        ? 'destructive'
        : 'neutral'
</script>

<div class="@container flex flex-col gap-6">
  {#if agents.error}
    <ReadFailed
      title="エージェントを読み込めませんでした"
      error={agents.error}
      onretry={() => registryReads.refresh()}
    />
  {/if}

  <div class="flex flex-col gap-3 @md:flex-row @md:items-center @md:justify-between">
    <div class="min-w-0 flex-1 @md:max-w-xs">
      <SearchInput
        bind:value={lists.filters.agents}
        label="エージェント一覧を検索"
        placeholder="エージェントを検索"
        clearLabel="エージェント検索をクリア"
      />
    </div>
    <AgentCreateMenu variant="button" oncreated={created} />
  </div>

  {#if !agents.current && !agents.error}
    <p role="status" class="text-sm text-muted-foreground">エージェントを読み込んでいます…</p>
  {:else if !agents.error}
    <Table.Records
      label="エージェント一覧"
      columns={[
        '名前',
        { label: '状態', class: 'w-24' },
        { label: '設定', class: 'w-20 text-end' },
        { label: '更新', class: 'w-40' },
        { label: '操作', class: 'w-60 text-end' },
      ]}
    >
      {#if visibleRows.length === 0}
        <Table.Record>
          <Table.RecordCell kind="full" colspan={5} class="text-center text-muted-foreground">
            {needle === '' ? 'エージェントはまだいません。' : '一致するエージェントはありません。'}
          </Table.RecordCell>
        </Table.Record>
      {/if}
      {#each visibleRows as agent (agent.agentId)}
        <Table.Record>
          <Table.RecordCell kind="title">
            <a
              {@attach lists.item(agent.agentId)}
              class="flex min-h-6 w-fit max-w-full items-center gap-1 rounded-md font-semibold wrap-anywhere underline-offset-4 hover:underline @max-2xl:w-full pointer-coarse:min-h-10 pointer-coarse:min-w-10"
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
              <span class="min-w-0">{agent.displayName}</span>
              <ChevronRight
                class="size-3.5 shrink-0 text-muted-foreground"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </a>
          </Table.RecordCell>
          <Table.RecordCell kind="status">
            <Badge variant={statusVariant(agent)}>{LIFECYCLE_WORDS[agent.status]}</Badge>
            {#if agent.purgeAfter}
              <div class="text-xs text-muted-foreground @max-2xl:max-w-28">
                {formatTime(agent.purgeAfter)} に削除
              </div>
            {/if}
          </Table.RecordCell>
          <Table.RecordCell label="設定" class="text-end">
            <Badge variant={agent.pending ? 'running' : 'neutral'}>
              {agent.pending ? '適用待ち' : '適用済み'}
            </Badge>
          </Table.RecordCell>
          <Table.RecordCell label="更新" class="text-muted-foreground tabular-nums">
            {formatTime(agent.updatedAt)}
          </Table.RecordCell>
          <Table.RecordCell kind="actions">
            <div class="flex flex-wrap justify-end gap-2 @max-2xl:justify-start">
              <AgentActions {agent} agents={rows} {onchanged} size="sm" />
            </div>
          </Table.RecordCell>
        </Table.Record>
      {/each}
    </Table.Records>
  {/if}
</div>
