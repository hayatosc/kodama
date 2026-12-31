<script lang="ts">
  import { page } from '$app/state'
  import { adminAgents } from '#features/manage-agent/api/agent-management.remote.js'
  import { answerWithin } from '#shared/api/answer-within.js'
  import { createQueryRefresh } from '#shared/api/query-refresh.js'
  import { readAgain } from '#shared/api/read-again.js'
  import { settingsFilters } from '#shared/config/settings-route.js'
  import { formatDay, formatDayTime } from '#shared/lib/dates.js'
  import { watch } from '#shared/lib/effects/index.js'
  import { joinFacts } from '#shared/lib/facts.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { FilterPanel } from '#shared/ui/filter-panel/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { Loading } from '#shared/ui/loading/index.js'
  import * as Select from '#shared/ui/select/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { SegmentedControl } from '#shared/ui/toggle-group/index.js'
  import { credentials, providerCatalog, readUsagePage, usage } from '../api/settings.remote.js'
  import {
    USAGE_RANGE_PRESETS,
    credentialName,
    credentialNumbers,
    defaultUsageRange,
    formatUsd,
    measuredAmount,
    usageAmount,
    usageFreshness,
    usageLabel,
    usageRangeDays,
    usageQueryRange,
  } from '../model/admin.js'
  import { keepFiltersInUrl } from '../model/filters-in-url.js'
  import ReadFailed from './ReadFailed.svelte'
  import type { UsageGroup, UsageReport, UsageTotals } from '@kodama/agents/protocol'

  let { visible }: { visible: boolean } = $props()

  let today = new Date()
  const initial = defaultUsageRange(today)
  const kept = settingsFilters(page.url.hash)
  let from = $state(kept.get('from') ?? initial.from)
  let through = $state(kept.get('through') ?? initial.through)
  let presets = $state(
    USAGE_RANGE_PRESETS.map((preset) => ({
      ...preset,
      ...usageRangeDays(today, preset.days),
    })),
  )
  const activePreset = $derived(
    presets.find((preset) => preset.from === from && preset.through === through)?.id,
  )
  const groups = {
    day: '日ごと',
    agent: 'エージェントごと',
    credential: '認証情報ごと',
    model: 'モデルごと',
  }
  const isGroup = (value: string | null): value is keyof typeof groups =>
    value !== null && value in groups
  const keptGroup = kept.get('group')
  let groupBy = $state<keyof typeof groups>(isGroup(keptGroup) ? keptGroup : 'day')
  keepFiltersInUrl('usage', () => {
    const usual = from === initial.from && through === initial.through
    return {
      from: usual ? undefined : from,
      through: usual ? undefined : through,
      group: groupBy === 'day' ? undefined : groupBy,
    }
  })
  const agents = adminAgents()
  const keys = credentials()
  const catalog = providerCatalog()
  const names = $derived.by(() => {
    const providerNames = new Map(
      (catalog.current?.providers ?? []).map((entry) => [entry.id, entry.name] as const),
    )
    const credentialList = keys.current ?? []
    const numbers = credentialNumbers(credentialList)
    return new Map<string, string>([
      ...providerNames,
      ...(agents.current ?? []).map((a) => [a.agentId, a.displayName] as const),
      ...credentialList.map(
        (row) =>
          [
            row.credentialId,
            credentialName(row, numbers.get(row.credentialId), providerNames),
          ] as const,
      ),
    ])
  })
  const query = $derived.by(() => {
    const range = usageQueryRange(from, through)
    return range && { ...range, groupBy }
  })
  const catalogReady = $derived(
    groupBy === 'agent'
      ? agents.current !== undefined && !agents.error
      : groupBy === 'credential'
        ? keys.current !== undefined && !keys.error
        : true,
  )
  const continuation = $derived.by(() => {
    void query
    void visible
    const next = $state<{ pages: UsageReport[]; loading: boolean; error?: unknown }>({
      pages: [],
      loading: false,
    })
    return next
  })
  const firstReads = createQueryRefresh(usage)
  const first = $derived(query && usage(query))
  const pages = $derived([first?.current, ...continuation.pages])
  const last = $derived(pages.at(-1))
  const stale = $derived(usageFreshness(pages))
  const count = new Intl.NumberFormat('ja-JP')
  /** What the period has none of would only repeat a zero in every row. */
  const shown = $derived.by(() => {
    const total = first?.current?.total
    const subscription = !total || total.subscriptionApiEquivalentUsd > 0
    return {
      failed: !total || total.failed > 0,
      unknown: !total || total.unknown > 0,
      subscription,
      payAsYouGo: !total || total.payAsYouGoCatalogCostUsd > 0 || !subscription,
    }
  })
  const summary = $derived.by(() => {
    const total = first?.current?.total
    if (!total) return []
    const failed = total.failed ? `（失敗 ${count.format(total.failed)}）` : ''
    return [
      ...(shown.payAsYouGo
        ? [
            {
              label: '従量課金',
              value: measuredAmount(total, total.payAsYouGoCatalogCostUsd, formatUsd),
            },
          ]
        : []),
      ...(shown.subscription
        ? [
            {
              label: 'サブスク換算',
              value: measuredAmount(total, total.subscriptionApiEquivalentUsd, formatUsd),
            },
          ]
        : []),
      {
        label: 'トークン',
        value: measuredAmount(total, total.totalTokens, (value) => count.format(value)),
      },
      { label: '呼び出し', value: `${count.format(total.attempts)}${failed}` },
    ]
  })

  function isNothing(group: UsageGroup, pick: (totals: UsageTotals) => number): boolean {
    return group.unknown === 0 && pick(group.reported) + pick(group.partial) === 0
  }

  watch(
    () => (visible ? query : undefined),
    (request) => {
      if (request) void firstReads.refresh(request)
    },
  )

  function applyPreset(days: number): void {
    today = new Date()
    const range = usageRangeDays(today, days)
    presets = USAGE_RANGE_PRESETS.map((preset) => ({
      ...preset,
      ...usageRangeDays(today, preset.days),
    }))
    from = range.from
    through = range.through
  }

  async function readMore(cursor: string): Promise<void> {
    const view = continuation
    if (
      !query ||
      !first ||
      view.loading ||
      firstReads.pending(query) ||
      first.loading ||
      last?.nextCursor !== cursor
    )
      return
    view.loading = true
    view.error = undefined
    try {
      const page = await answerWithin(readUsagePage({ ...query, cursor }))
      view.pages.push(page)
    } catch (error) {
      view.error = error
    } finally {
      view.loading = false
    }
  }

  const empty = $derived(
    Boolean(last && !last.nextCursor) &&
      pages.every((report) => (report?.groups.length ?? 0) === 0),
  )
</script>

<div class="flex flex-col gap-6">
  <FilterPanel
    label="期間と集計単位"
    summary={joinFacts([
      `${formatDay(`${from}T00:00`)}〜${formatDay(`${through}T00:00`)}（UTC）`,
      groups[groupBy],
    ])}
  >
    {#snippet primary()}
      <SegmentedControl
        label="期間のプリセット"
        options={presets}
        selected={activePreset}
        onselect={(item) => applyPreset(item.days)}
      />
    {/snippet}
    <div class="grid gap-3 @xl:grid-cols-3">
      <Field.Root>
        <Field.Label>開始日（UTC）</Field.Label>
        <Input type="date" bind:value={from} />
      </Field.Root>
      <Field.Root>
        <Field.Label>終了日（UTC）</Field.Label>
        <Input type="date" bind:value={through} />
      </Field.Root>
      <Field.Root>
        <Field.Label>集計単位</Field.Label>
        <Select.Root
          name="groupBy"
          value={groupBy}
          onchange={(event) => {
            const value = event.currentTarget.value
            if (isGroup(value)) groupBy = value
          }}
        >
          {#each Object.entries(groups) as [value, label] (value)}
            <Select.Item {value}>{label}</Select.Item>
          {/each}
        </Select.Root>
      </Field.Root>
    </div>
  </FilterPanel>

  {#if !query}
    <Callout.Root variant="destructive">
      <Callout.Title>期間が正しくありません</Callout.Title>
      <Callout.Description>
        開始日と終了日を含めて1〜366日になるように指定してください。
      </Callout.Description>
    </Callout.Root>
  {:else if stale}
    <Callout.Root>
      <Callout.Title>集計が完了していません</Callout.Title>
      <Callout.Description>
        {stale.sources}件中{
          stale.pendingSources
        }件のエージェントは未集計か、集計が古いままです{stale.oldestCheckedAt
          ? `（最も古い集計 ${formatDayTime(stale.oldestCheckedAt)}）`
          : ''}。
      </Callout.Description>
    </Callout.Root>
  {/if}

  {#if query && first}
    {#if !empty}
      {#if summary.length}
        <section aria-label="期間の合計" class="@container">
          <dl class="grid grid-cols-2 gap-x-4 gap-y-3 @2xl:grid-cols-4">
            {#each summary as item (item.label)}
              <div class="min-w-0">
                <dt class="text-xs font-normal text-muted-foreground">{item.label}</dt>
                <dd class="type-xl font-semibold wrap-normal break-keep tabular-nums">
                  {item.value}
                </dd>
              </div>
            {/each}
          </dl>
        </section>
      {/if}
      <Table.Records
        label="使用量の集計"
        columns={[
          '区分',
          { label: '呼び出し', class: 'w-22 text-end' },
          ...(shown.failed ? [{ label: '失敗', class: 'w-18 text-end' }] : []),
          { label: 'トークン', class: 'w-[18%] text-end' },
          ...(shown.payAsYouGo ? [{ label: '従量課金', class: 'w-[15%] text-end' }] : []),
          ...(shown.subscription ? [{ label: 'サブスク換算', class: 'w-[18%] text-end' }] : []),
          ...(shown.unknown ? [{ label: '量が不明', class: 'w-20 text-end' }] : []),
        ]}
      >
        {#each pages as report, index (index)}
          {#each report?.groups ?? [] as group (group.key)}
            <Table.Record metrics>
              <Table.RecordCell kind="full" class="font-semibold">
                {usageLabel(group, names, catalogReady ? '削除済み' : '不明')}
              </Table.RecordCell>
              <Table.RecordCell kind="metric" label="呼び出し">
                {count.format(group.attempts)}
              </Table.RecordCell>
              {#if shown.failed}
                <Table.RecordCell kind="metric" label="失敗" blank={group.failed === 0}>
                  {count.format(group.failed)}
                </Table.RecordCell>
              {/if}
              <Table.RecordCell kind="metric" label="トークン">
                {usageAmount(
                  group,
                  (totals) => totals.totalTokens,
                  (value) => count.format(value),
                )}
              </Table.RecordCell>
              {#if shown.payAsYouGo}
                <Table.RecordCell
                  kind="metric"
                  label="従量課金"
                  blank={isNothing(group, (totals) => totals.payAsYouGoCatalogCostUsd)}
                >
                  {usageAmount(group, (totals) => totals.payAsYouGoCatalogCostUsd, formatUsd)}
                </Table.RecordCell>
              {/if}
              {#if shown.subscription}
                <Table.RecordCell
                  kind="metric"
                  label="サブスク換算"
                  blank={isNothing(group, (totals) => totals.subscriptionApiEquivalentUsd)}
                >
                  {usageAmount(group, (totals) => totals.subscriptionApiEquivalentUsd, formatUsd)}
                </Table.RecordCell>
              {/if}
              {#if shown.unknown}
                <Table.RecordCell kind="metric" label="量が不明" blank={group.unknown === 0}>
                  {count.format(group.unknown)}
                </Table.RecordCell>
              {/if}
            </Table.Record>
          {/each}
        {/each}
      </Table.Records>
      <p class="text-xs text-muted-foreground">
        {#if shown.payAsYouGo}従量課金はカタログ価格です。{/if}{#if shown.subscription}
          サブスク換算は、同じ利用量を API 料金で計算した参考額です。
        {/if}
      </p>
    {/if}

    {#if first.error}
      <ReadFailed
        title="使用量を読み込めませんでした"
        error={first.error}
        onretry={() => query && firstReads.refresh(query)}
      />
    {:else if !first.current}
      <Loading label="使用量を読み込んでいます…" onretry={() => first && readAgain(first)} />
    {:else if last?.nextCursor}
      {const next = $derived(last.nextCursor)}
      {#if continuation.error !== undefined}
        <ReadFailed
          title="使用量を読み込めませんでした"
          error={continuation.error}
          onretry={() => void readMore(next)}
        />
      {:else}
        <div class="flex items-center gap-3">
          <p class="text-sm text-muted-foreground">この期間のデータには続きがあります。</p>
          <Button
            variant="secondary"
            disabled={firstReads.pending(query) || first.loading || continuation.loading}
            onclick={() => void readMore(next)}
          >
            さらに読み込む
          </Button>
        </div>
      {/if}
    {:else if empty}
      <p class="text-sm text-muted-foreground">
        {stale ? 'この期間の使用量はまだ集計されていません。' : 'この期間の使用量はありません。'}
      </p>
    {/if}
  {/if}
</div>
