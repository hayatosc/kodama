<script lang="ts">
  import { adminAgents } from '#features/manage-agent/api/agent-management.remote.js'
  import { createQueryRefresh } from '#shared/api/query-refresh.js'
  import { watch } from '#shared/lib/effects/index.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as Select from '#shared/ui/select/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { credentials, providerCatalog, readUsagePage, usage } from '../api/settings.remote.js'
  import {
    USAGE_RANGE_PRESETS,
    credentialName,
    credentialNumbers,
    defaultUsageRange,
    formatTime,
    formatUsd,
    usageAmount,
    usageFreshness,
    usageLabel,
    usageRangeDays,
  } from '../model/admin.js'
  import ReadFailed from './ReadFailed.svelte'
  import type { UsageReport } from '@kodama/agents/protocol'

  let { visible }: { visible: boolean } = $props()

  let today = new Date()
  const initial = defaultUsageRange(today)
  let from = $state(initial.from)
  let to = $state(initial.to)
  let presets = $state(
    USAGE_RANGE_PRESETS.map((preset) => ({
      ...preset,
      ...usageRangeDays(today, preset.days),
    })),
  )
  const activePreset = $derived(
    presets.find((preset) => preset.from === from && preset.to === to)?.id,
  )
  let groupBy = $state<'day' | 'agent' | 'credential' | 'model'>('day')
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
  const query = $derived({ from, to, groupBy })
  const catalogReady = $derived(
    query.groupBy === 'agent'
      ? agents.current !== undefined && !agents.error
      : query.groupBy === 'credential'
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
  const first = $derived(usage(query))
  const pages = $derived([first.current, ...continuation.pages])
  const last = $derived(pages.at(-1))
  const stale = $derived(usageFreshness(pages))
  const validRange = $derived.by(() => {
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000
    return days >= 1 && days <= 366
  })
  const count = new Intl.NumberFormat('ja-JP')

  watch(
    () => (visible && validRange ? query : undefined),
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
    to = range.to
  }

  async function readMore(cursor: string): Promise<void> {
    const view = continuation
    if (view.loading || firstReads.pending(query) || first.loading || last?.nextCursor !== cursor)
      return
    view.loading = true
    view.error = undefined
    try {
      const page = await readUsagePage({ ...query, cursor })
      view.pages.push(page)
    } catch (error) {
      view.error = error
    } finally {
      view.loading = false
    }
  }
</script>

<div class="flex flex-col gap-4">
  <div
    class="flex w-fit flex-wrap items-center gap-1 rounded-lg bg-muted p-1"
    role="group"
    aria-label="期間のプリセット"
  >
    {#each presets as preset (preset.id)}
      <button
        type="button"
        class={cn(
          'rounded-md border border-transparent px-3 py-1.5 text-sm font-semibold',
          activePreset === preset.id
            ? 'bg-background text-foreground shadow-sm'
            : 'bg-transparent text-muted-foreground hover:text-foreground',
        )}
        aria-pressed={activePreset === preset.id}
        onclick={() => applyPreset(preset.days)}
      >
        {preset.label}
      </button>
    {/each}
  </div>
  <div class="grid gap-4 sm:grid-cols-3">
    <Field.Root>
      <Field.Label>開始日（UTC）</Field.Label>
      <Input type="date" bind:value={from} />
    </Field.Root>
    <Field.Root>
      <Field.Label>終了日（UTC、この日を含まない）</Field.Label>
      <Input type="date" bind:value={to} />
    </Field.Root>
    <Field.Root>
      <Field.Label>集計単位</Field.Label>
      <Select.Root
        name="groupBy"
        value={groupBy}
        onchange={(event) => {
          const value = event.currentTarget.value
          if (value === 'day' || value === 'agent' || value === 'credential' || value === 'model') {
            groupBy = value
          }
        }}
      >
        <Select.Item value="day">日ごと</Select.Item>
        <Select.Item value="agent">エージェントごと</Select.Item>
        <Select.Item value="credential">認証情報ごと</Select.Item>
        <Select.Item value="model">モデルごと</Select.Item>
      </Select.Root>
    </Field.Root>
  </div>

  {#if !validRange}
    <Callout.Root variant="destructive">
      <Callout.Title>期間が正しくありません</Callout.Title>
      <Callout.Description>
        期間は 1〜366 日の範囲で、終了日を開始日より後にしてください。
      </Callout.Description>
    </Callout.Root>
  {:else if stale}
    <Callout.Root>
      <Callout.Title>集計が完了していません</Callout.Title>
      <Callout.Description>
        {stale.pendingSources} / {stale.sources}
        のエージェントは未集計か、集計が古いままです（最も古い集計 {formatTime(
          stale.oldestCheckedAt,
        )}）。
      </Callout.Description>
    </Callout.Root>
  {/if}

  {#if validRange}
    <Table.Root label="使用量の集計" class="@max-sm:block">
      <Table.Header class="@max-sm:hidden">
        <Table.Row>
          <Table.Head>区分</Table.Head>
          <Table.Head class="text-end">呼び出し</Table.Head>
          <Table.Head class="text-end">失敗</Table.Head>
          <Table.Head class="text-end">トークン</Table.Head>
          <Table.Head class="text-end">従量課金（カタログ価格）</Table.Head>
          <Table.Head class="text-end">サブスクリプション（API 料金換算の参考値）</Table.Head>
          <Table.Head class="text-end">不明</Table.Head>
        </Table.Row>
      </Table.Header>
      <Table.Body class="@max-sm:block">
        {#each pages as page, index (index)}
          {#each page?.groups ?? [] as group (group.key)}
            <Table.Row
              class="@max-sm:mb-3 @max-sm:grid @max-sm:grid-cols-2 @max-sm:gap-x-3 @max-sm:gap-y-2 @max-sm:rounded-xl @max-sm:border @max-sm:p-3 @max-sm:hover:bg-transparent"
            >
              <Table.Cell
                class="whitespace-nowrap @max-sm:col-span-2 @max-sm:border-0 @max-sm:p-0 @max-sm:font-semibold @max-sm:whitespace-normal"
              >
                {usageLabel(group, names, catalogReady ? '削除済み' : '不明')}
              </Table.Cell>
              <Table.Cell
                class="text-end whitespace-nowrap tabular-nums @max-sm:flex @max-sm:flex-col @max-sm:gap-0.5 @max-sm:border-0 @max-sm:p-0 @max-sm:text-start @max-sm:whitespace-normal"
              >
                <span class="hidden @max-sm:block @max-sm:text-xs @max-sm:text-muted-foreground">
                  呼び出し
                </span><span>{count.format(group.attempts)}</span>
              </Table.Cell>
              <Table.Cell
                class="text-end whitespace-nowrap tabular-nums @max-sm:flex @max-sm:flex-col @max-sm:gap-0.5 @max-sm:border-0 @max-sm:p-0 @max-sm:text-start @max-sm:whitespace-normal"
              >
                <span class="hidden @max-sm:block @max-sm:text-xs @max-sm:text-muted-foreground">
                  失敗
                </span><span>{count.format(group.failed)}</span>
              </Table.Cell>
              <Table.Cell
                class="text-end whitespace-nowrap tabular-nums @max-sm:flex @max-sm:flex-col @max-sm:gap-0.5 @max-sm:border-0 @max-sm:p-0 @max-sm:text-start @max-sm:whitespace-normal"
              >
                <span class="hidden @max-sm:block @max-sm:text-xs @max-sm:text-muted-foreground">
                  トークン
                </span><span>
                  {usageAmount(
                    group,
                    (totals) => totals.totalTokens,
                    (value) => count.format(value),
                  )}
                </span>
              </Table.Cell>
              <Table.Cell
                class="text-end whitespace-nowrap tabular-nums @max-sm:flex @max-sm:flex-col @max-sm:gap-0.5 @max-sm:border-0 @max-sm:p-0 @max-sm:text-start @max-sm:whitespace-normal"
              >
                <span class="hidden @max-sm:block @max-sm:text-xs @max-sm:text-muted-foreground">
                  従量課金
                </span><span>
                  {usageAmount(group, (totals) => totals.payAsYouGoCatalogCostUsd, formatUsd)}
                </span>
              </Table.Cell>
              <Table.Cell
                class="text-end whitespace-nowrap tabular-nums @max-sm:flex @max-sm:flex-col @max-sm:gap-0.5 @max-sm:border-0 @max-sm:p-0 @max-sm:text-start @max-sm:whitespace-normal"
              >
                <span class="hidden @max-sm:block @max-sm:text-xs @max-sm:text-muted-foreground">
                  サブスクリプション換算
                </span><span>
                  {usageAmount(group, (totals) => totals.subscriptionApiEquivalentUsd, formatUsd)}
                </span>
              </Table.Cell>
              <Table.Cell
                class="text-end whitespace-nowrap tabular-nums @max-sm:flex @max-sm:flex-col @max-sm:gap-0.5 @max-sm:border-0 @max-sm:p-0 @max-sm:text-start @max-sm:whitespace-normal"
              >
                <span class="hidden @max-sm:block @max-sm:text-xs @max-sm:text-muted-foreground">
                  不明
                </span><span>{count.format(group.unknown)}</span>
              </Table.Cell>
            </Table.Row>
          {/each}
        {/each}
      </Table.Body>
    </Table.Root>

    {#if first.error}
      <ReadFailed
        title="使用量を読み込めませんでした"
        error={first.error}
        onretry={() => firstReads.refresh(query)}
      />
    {:else if last?.nextCursor}
      {@const next = last.nextCursor}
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
    {:else if last && pages.every((page) => (page?.groups.length ?? 0) === 0)}
      <p class="text-sm text-muted-foreground">
        {stale ? 'この期間の使用量はまだ集計されていません。' : 'この期間の使用量はありません。'}
      </p>
    {/if}
  {/if}
</div>
