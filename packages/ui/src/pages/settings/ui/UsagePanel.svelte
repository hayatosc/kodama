<script lang="ts">
  import { watch } from '#shared/lib/effects/index.js'
  import { createQueryRefresh } from '#shared/lib/query-refresh.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as Select from '#shared/ui/select/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { adminAgents, readUsagePage, usage } from '../api/settings.remote.js'
  import {
    defaultUsageRange,
    formatTime,
    formatUsd,
    usageAmount,
    usageFreshness,
    usageLabel,
  } from '../model/admin.js'
  import ReadFailed from './ReadFailed.svelte'
  import type { UsageReport } from '@kodama/agents/protocol'

  let { visible }: { visible: boolean } = $props()

  const initial = defaultUsageRange(new Date())
  let from = $state(initial.from)
  let to = $state(initial.to)
  let groupBy: 'day' | 'agent' | 'credential' | 'model' = $state('day')
  const agents = adminAgents()
  const names = $derived(new Map((agents.current ?? []).map((a) => [a.agentId, a.displayName])))
  const query = $derived({ from, to, groupBy })
  /** Replaced on reopen or filter change; a late response can only update its own view. */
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
      <Callout.Description
        >期間は 1〜366 日の範囲で、終了日を開始日より後にしてください。</Callout.Description
      >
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
    <Table.Root label="使用量の集計">
      <Table.Header>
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
      <Table.Body>
        {#each pages as page, index (index)}
          {#each page?.groups ?? [] as group (group.key)}
            <Table.Row>
              <Table.Cell class="whitespace-nowrap">{usageLabel(group, names)}</Table.Cell>
              <Table.Cell class="text-end whitespace-nowrap tabular-nums"
                >{count.format(group.attempts)}</Table.Cell
              >
              <Table.Cell class="text-end whitespace-nowrap tabular-nums"
                >{count.format(group.failed)}</Table.Cell
              >
              <Table.Cell class="text-end whitespace-nowrap tabular-nums">
                {usageAmount(
                  group,
                  (totals) => totals.totalTokens,
                  (value) => count.format(value),
                )}
              </Table.Cell>
              <Table.Cell class="text-end whitespace-nowrap tabular-nums">
                {usageAmount(group, (totals) => totals.payAsYouGoCatalogCostUsd, formatUsd)}
              </Table.Cell>
              <Table.Cell class="text-end whitespace-nowrap tabular-nums">
                {usageAmount(group, (totals) => totals.subscriptionApiEquivalentUsd, formatUsd)}
              </Table.Cell>
              <Table.Cell class="text-end whitespace-nowrap tabular-nums"
                >{count.format(group.unknown)}</Table.Cell
              >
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
            onclick={() => void readMore(next)}>さらに読み込む</Button
          >
        </div>
      {/if}
    {:else if last && pages.every((page) => (page?.groups.length ?? 0) === 0)}
      <p class="text-sm text-muted-foreground">
        {stale ? 'この期間の使用量はまだ集計されていません。' : 'この期間の使用量はありません。'}
      </p>
    {/if}
  {/if}
</div>
