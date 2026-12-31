<script lang="ts">
  import { page } from '$app/state'
  import { adminAgents } from '#features/manage-agent/api/agent-management.remote.js'
  import { createQueryRefresh } from '#shared/api/query-refresh.js'
  import { readAgain } from '#shared/api/read-again.js'
  import { settingsFilters } from '#shared/config/settings-route.js'
  import { formatDayTime } from '#shared/lib/dates.js'
  import { useMount, watch } from '#shared/lib/effects/index.js'
  import { held } from '#shared/lib/held.svelte.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { FilterPanel } from '#shared/ui/filter-panel/index.js'
  import { Folded } from '#shared/ui/folded/index.js'
  import { Loading } from '#shared/ui/loading/index.js'
  import { SearchInput } from '#shared/ui/search-input/index.js'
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
    namesOf,
  } from '../model/admin.js'
  import { keepFiltersInUrl } from '../model/filters-in-url.js'
  import ReadFailed from './ReadFailed.svelte'

  let { visibleRevision }: { visibleRevision: number | undefined } = $props()

  const PERIODS = [
    { id: 'all', label: 'すべての期間', duration: undefined },
    { id: '24h', label: '直近24時間', duration: 24 * 60 * 60 * 1000 },
    { id: '7d', label: '直近7日', duration: 7 * 24 * 60 * 60 * 1000 },
    { id: '30d', label: '直近30日', duration: 30 * 24 * 60 * 60 * 1000 },
  ] as const

  type PeriodId = (typeof PERIODS)[number]['id']
  type AuditFilter = ReturnType<typeof auditQueryOf>

  const kept = settingsFilters(page.url.hash)
  const keptSource = kept.get('source')
  let action = $state(
    AUDIT_ACTION_OPTIONS.find((option) => option.value === kept.get('action'))?.value ?? '',
  )
  let source = $state<'' | 'operator' | 'system'>(
    keptSource === 'operator' || keptSource === 'system' ? keptSource : '',
  )
  let targetId = $state(kept.get('target') ?? '')
  let period = $state<PeriodId>(
    PERIODS.find((option) => option.id === kept.get('period'))?.id ?? 'all',
  )
  let search = $state(kept.get('q') ?? '')
  let searchInput = $state(kept.get('q') ?? '')
  keepFiltersInUrl('audit', () => ({
    q: search,
    action,
    source,
    target: targetId,
    period: period === 'all' ? undefined : period,
  }))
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
  const appliedCount = $derived([action, source, targetId, from].filter(Boolean).length)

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
  const failed = $derived(pages.find((read) => read.error !== undefined))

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

<div class="flex flex-col gap-6">
  <FilterPanel
    summary={appliedCount ? `${appliedCount}件の条件を適用中` : undefined}
    onreset={hasFilter ? resetFilters : undefined}
  >
    {#snippet primary()}
      <form
        onsubmit={(event) => {
          event.preventDefault()
          applySearch(searchInput)
        }}
      >
        <SearchInput
          bind:value={() => searchInput, scheduleSearch}
          label="変更履歴を検索"
          placeholder="操作・対象・内容を検索"
          clearLabel="変更履歴の検索をクリア"
          onclear={() => applySearch('')}
        />
      </form>
    {/snippet}
    <div class="grid gap-3 @sm:grid-cols-2 @3xl:grid-cols-4">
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
  </FilterPanel>

  <Table.Records
    label="変更の一覧"
    columns={[
      { label: '日時', class: 'w-40' },
      { label: '操作', class: 'w-[21%]' },
      '対象',
      { label: '変更元', class: 'w-16' },
      { label: '内容', class: 'w-[30%]' },
    ]}
  >
    {#each pages as loaded, index (index)}
      {#each loaded.current?.entries ?? [] as entry (entry.seq)}
        {const actionWord = $derived(auditAction(entry.action))}
        {const detail = $derived(auditDetail(entry.detail, name, providerNames))}
        <Table.Record>
          <Table.RecordCell label="日時" class="tabular-nums">
            {formatDayTime(entry.at)}
          </Table.RecordCell>
          <Table.RecordCell kind="title">{actionWord}</Table.RecordCell>
          <Table.RecordCell label="対象">{auditTarget(entry, name)}</Table.RecordCell>
          <Table.RecordCell kind="status" class="text-xs text-muted-foreground">
            {entry.source === 'operator' ? '手動' : 'システム'}
          </Table.RecordCell>
          <Table.RecordCell
            label="内容"
            blank={!detail}
            class="text-xs wrap-break-word text-muted-foreground"
          >
            {#if detail}
              <Folded class="max-h-[6lh]" buttonClass="mx-0">{detail}</Folded>
            {/if}
          </Table.RecordCell>
        </Table.Record>
      {/each}
    {/each}
  </Table.Records>
  {#if failed}
    <ReadFailed
      title="変更履歴を読み込めませんでした"
      error={failed.error}
      onretry={() => (failed === first ? firstReads.refresh(filter) : readAgain(failed))}
    />
  {:else if last && !last.current}
    <Loading label="変更履歴を読み込んでいます…" onretry={() => readAgain(last)} />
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
  {:else if last?.current && pages.every((read) => (read.current?.entries.length ?? 0) === 0)}
    <div class="flex flex-col items-start gap-2">
      <p class="text-sm text-muted-foreground">
        {hasFilter ? '条件に一致する変更はありません。' : 'まだ記録はありません。'}
      </p>
    </div>
  {/if}
</div>
