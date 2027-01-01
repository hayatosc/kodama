<script lang="ts">
  import Search from '@lucide/svelte/icons/search'
  import X from '@lucide/svelte/icons/x'
  import { adminAgents } from '#features/manage-agent/api/agent-management.remote.js'
  import { createQueryRefresh } from '#shared/api/query-refresh.js'
  import { readAgain } from '#shared/api/query-refresh.js'
  import { useMount, watch } from '#shared/lib/effects/index.js'
  import { held } from '#shared/lib/last-value.svelte.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as Select from '#shared/ui/select/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { audit, credentials, mcpCatalog, providerCatalog } from '../api/settings.remote.js'
  import {
    AUDIT_ACTION_OPTIONS,
    auditAction,
    auditDetail,
    auditQueryOf,
    auditTarget,
    credentialName,
    credentialNumbers,
    formatTime,
    namesOf,
  } from '../model/admin.js'
  import ReadFailed from '../ui/ReadFailed.svelte'

  let { visibleRevision }: { visibleRevision: number | undefined } = $props()

  const PERIODS = [
    { id: 'all', label: 'すべての期間', duration: undefined },
    { id: '24h', label: '直近24時間', duration: 24 * 60 * 60 * 1000 },
    { id: '7d', label: '直近7日', duration: 7 * 24 * 60 * 60 * 1000 },
    { id: '30d', label: '直近30日', duration: 30 * 24 * 60 * 60 * 1000 },
  ] as const

  type PeriodId = (typeof PERIODS)[number]['id']
  type AuditFilter = ReturnType<typeof auditQueryOf>

  let action = $state('')
  let source = $state<'' | 'operator' | 'system'>('')
  let targetId = $state('')
  let period = $state<PeriodId>('all')
  let search = $state('')
  let searchInput = $state('')
  let searchTimer: ReturnType<typeof setTimeout> | undefined

  useMount(() => () => clearTimeout(searchTimer))

  function startOf(id: PeriodId): { from: number | undefined } {
    const duration = PERIODS.find((option) => option.id === id)?.duration
    return { from: duration === undefined ? undefined : Date.now() - duration }
  }

  const range = held(() => (visibleRevision === undefined ? undefined : startOf(period)), {
    from: undefined,
  })
  const from = $derived(range.current.from)

  const filter = $derived(
    auditQueryOf({
      action,
      source,
      targetId,
      from,
      search,
    }),
  )
  const filterKey = $derived(JSON.stringify(filter))
  const hasFilter = $derived(filterKey !== '{}')

  let cursors: (number | undefined)[] = $derived.by(() => {
    void visibleRevision
    void filterKey
    void period
    return [undefined]
  })

  const first = $derived(audit(filter))
  const firstReads = createQueryRefresh<AuditFilter>((request) => audit(request))
  watch(
    () => visibleRevision,
    (revision) => {
      if (revision === undefined) return
      void firstReads.refresh(filter)
    },
  )

  const agents = adminAgents()
  const keys = credentials()
  const mcp = mcpCatalog()
  const catalog = providerCatalog()
  const providerNames = $derived(
    new Map((catalog.current?.providers ?? []).map((entry) => [entry.id, entry.name])),
  )
  const name = $derived(
    namesOf(agents.current ?? [], keys.current ?? [], mcp.current?.servers ?? [], providerNames),
  )
  const numbers = $derived(credentialNumbers(keys.current ?? []))
  const targetOptions = $derived([
    ...(agents.current ?? []).map((agent) => ({
      value: agent.agentId,
      label: agent.displayName,
    })),
    ...(keys.current ?? []).map((row) => ({
      value: row.credentialId,
      label: credentialName(row, numbers.get(row.credentialId), providerNames),
    })),
    ...(mcp.current?.servers ?? []).map((server) => ({
      value: server.serverId,
      label: server.name,
    })),
  ])
  const pages = $derived(
    cursors.map((before) => (before === undefined ? first : audit({ ...filter, before }))),
  )
  const last = $derived(pages.at(-1))
  const failed = $derived(pages.find((page) => page.error !== undefined))

  function scheduleSearch(value: string): void {
    searchInput = value
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => {
      search = value.trim()
    }, 250)
  }

  function applySearch(value: string): void {
    clearTimeout(searchTimer)
    searchInput = value
    search = value.trim()
  }

  function choosePeriod(value: string): void {
    const next = PERIODS.find((option) => option.id === value)
    if (next) period = next.id
  }

  function resetFilters(): void {
    action = ''
    source = ''
    targetId = ''
    period = 'all'
    applySearch('')
  }
</script>

<div class="flex flex-col gap-4">
  <div class="flex flex-col gap-3 rounded-xl border p-3">
    <form
      class="relative"
      onsubmit={(event) => {
        event.preventDefault()
        applySearch(searchInput)
      }}
    >
      <Search
        class="pointer-events-none absolute inset-s-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
        strokeWidth={1.75}
      />
      <Input
        type="search"
        class="bg-background px-8"
        placeholder="操作・対象・内容を検索"
        aria-label="監査ログを検索"
        value={searchInput}
        oninput={(event) => scheduleSearch(event.currentTarget.value)}
      />
      {#if searchInput}
        <button
          type="button"
          class="absolute inset-e-1 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 pointer-coarse:size-10"
          aria-label="監査ログの検索をクリア"
          onclick={() => applySearch('')}
        >
          <X class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
        </button>
      {/if}
    </form>
    <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Field.Root>
        <Field.Label>操作</Field.Label>
        <Select.Root
          class="w-full min-w-0"
          name="audit-action"
          value={action}
          onchange={(event) => (action = event.currentTarget.value)}
        >
          <Select.Item value="">すべての操作</Select.Item>
          {#each AUDIT_ACTION_OPTIONS as option (option.value)}
            <Select.Item value={option.value}>{option.label}</Select.Item>
          {/each}
        </Select.Root>
      </Field.Root>
      <Field.Root>
        <Field.Label>変更元</Field.Label>
        <Select.Root
          class="w-full min-w-0"
          name="audit-source"
          value={source}
          onchange={(event) => {
            const value = event.currentTarget.value
            if (value === '' || value === 'operator' || value === 'system') source = value
          }}
        >
          <Select.Item value="">すべての変更元</Select.Item>
          <Select.Item value="operator">手動</Select.Item>
          <Select.Item value="system">システム</Select.Item>
        </Select.Root>
      </Field.Root>
      <Field.Root>
        <Field.Label>対象</Field.Label>
        <Select.Root
          class="w-full min-w-0"
          name="audit-target"
          value={targetId}
          onchange={(event) => (targetId = event.currentTarget.value)}
        >
          <Select.Item value="">すべての対象</Select.Item>
          {#each targetOptions as option (option.value)}
            <Select.Item value={option.value}>{option.label}</Select.Item>
          {/each}
        </Select.Root>
      </Field.Root>
      <Field.Root>
        <Field.Label>期間</Field.Label>
        <Select.Root
          class="w-full min-w-0"
          name="audit-period"
          value={period}
          onchange={(event) => choosePeriod(event.currentTarget.value)}
        >
          {#each PERIODS as option (option.id)}
            <Select.Item value={option.id}>{option.label}</Select.Item>
          {/each}
        </Select.Root>
      </Field.Root>
    </div>
  </div>

  <Table.Root label="監査ログ" class="@max-sm:block">
    <Table.Header class="@max-sm:hidden">
      <Table.Row>
        <Table.Head>日時</Table.Head>
        <Table.Head>操作</Table.Head>
        <Table.Head>対象</Table.Head>
        <Table.Head>変更元</Table.Head>
        <Table.Head>内容</Table.Head>
      </Table.Row>
    </Table.Header>
    <Table.Body class="@max-sm:block">
      {#each pages as page, index (index)}
        {#each page.current?.entries ?? [] as entry (entry.seq)}
          {const actionWord = $derived(auditAction(entry.action))}
          <Table.Row
            class="@max-sm:mb-3 @max-sm:flex @max-sm:flex-col @max-sm:gap-1 @max-sm:rounded-xl @max-sm:border @max-sm:p-3 @max-sm:hover:bg-transparent"
          >
            <Table.Cell
              class="whitespace-nowrap tabular-nums @max-sm:flex @max-sm:flex-col @max-sm:gap-0.5 @max-sm:border-0 @max-sm:p-0 @max-sm:whitespace-normal"
            >
              <span class="hidden @max-sm:block @max-sm:text-xs @max-sm:text-muted-foreground">
                日時
              </span><span>{formatTime(entry.at)}</span>
            </Table.Cell>
            <Table.Cell
              class="whitespace-nowrap @max-sm:flex @max-sm:flex-col @max-sm:gap-0.5 @max-sm:border-0 @max-sm:p-0 @max-sm:whitespace-normal"
            >
              <span class="hidden @max-sm:block @max-sm:text-xs @max-sm:text-muted-foreground">
                操作
              </span><span>{actionWord}</span>
            </Table.Cell>
            <Table.Cell
              class="whitespace-nowrap @max-sm:flex @max-sm:flex-col @max-sm:gap-0.5 @max-sm:border-0 @max-sm:p-0 @max-sm:whitespace-normal"
            >
              <span class="hidden @max-sm:block @max-sm:text-xs @max-sm:text-muted-foreground">
                対象
              </span><span>{auditTarget(entry, name)}</span>
            </Table.Cell>
            <Table.Cell
              class="whitespace-nowrap @max-sm:flex @max-sm:flex-col @max-sm:gap-0.5 @max-sm:border-0 @max-sm:p-0 @max-sm:whitespace-normal"
            >
              <span class="hidden @max-sm:block @max-sm:text-xs @max-sm:text-muted-foreground">
                変更元
              </span><span>{entry.source === 'operator' ? '手動' : 'システム'}</span>
            </Table.Cell>
            <Table.Cell
              class="min-w-64 text-xs wrap-break-word text-muted-foreground @max-sm:flex @max-sm:min-w-0 @max-sm:flex-col @max-sm:gap-0.5 @max-sm:border-0 @max-sm:p-0 @max-sm:whitespace-normal"
            >
              <span class="hidden @max-sm:block @max-sm:text-xs @max-sm:text-muted-foreground">
                内容
              </span><span>{auditDetail(entry.detail, name, providerNames)}</span>
            </Table.Cell>
          </Table.Row>
        {/each}
      {/each}
    </Table.Body>
  </Table.Root>
  {#if failed}
    <ReadFailed
      title="監査ログを読み込めませんでした"
      error={failed.error}
      onretry={() => (failed === first ? firstReads.refresh(filter) : readAgain(failed))}
    />
  {:else if last?.current?.nextCursor}
    {const next = $derived(last.current.nextCursor)}
    <div>
      <Button
        variant="secondary"
        disabled={firstReads.pending(filter) || first.loading}
        onclick={() => (cursors = [...cursors, next])}
      >
        さらに読み込む
      </Button>
    </div>
  {:else if last?.current && pages.every((page) => (page.current?.entries.length ?? 0) === 0)}
    <div class="flex flex-col items-start gap-2">
      <p class="text-sm text-muted-foreground">
        {hasFilter ? '条件に一致する監査ログはありません。' : 'まだ記録はありません。'}
      </p>
      {#if hasFilter}
        <Button variant="secondary" size="sm" onclick={resetFilters}>絞り込みを解除</Button>
      {/if}
    </div>
  {/if}
</div>
