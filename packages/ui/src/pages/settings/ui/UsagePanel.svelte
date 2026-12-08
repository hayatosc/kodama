<script lang="ts">
  import { untrack } from 'svelte'
  import { createQueryRefresh } from '#shared/lib/query-refresh.js'
  import { readAgain } from '#shared/lib/read-again.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as Select from '#shared/ui/select/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { adminAgents, usage } from '../api/settings.remote.js'
  import {
    defaultUsageRange,
    formatTime,
    formatUsd,
    usageAmount,
    usageFreshness,
    usageLabel,
  } from '../model/admin.js'
  import ReadFailed from './ReadFailed.svelte'

  let { visible }: { visible: boolean } = $props()

  const initial = defaultUsageRange(new Date())
  let from = $state(initial.from)
  let to = $state(initial.to)
  let groupBy: 'day' | 'agent' | 'credential' | 'model' = $state('day')
  /** The cursors of the further pages read; another range or grouping starts from its first page. */
  let cursors: string[] = $state([])

  const agents = adminAgents()
  const names = $derived(new Map((agents.current ?? []).map((a) => [a.agentId, a.displayName])))
  const query = $derived({ from, to, groupBy })
  const firstReads = createQueryRefresh(usage)
  const first = $derived(usage(query))
  const pages = $derived([first, ...cursors.map((cursor) => usage({ ...query, cursor }))])
  const last = $derived(pages.at(-1))
  const failed = $derived(pages.find((page) => page.error !== undefined))
  const stale = $derived(usageFreshness(pages.map((page) => page.current)))
  const validRange = $derived.by(() => {
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000
    return days >= 1 && days <= 366
  })
  const count = new Intl.NumberFormat('ja-JP')

  $effect(() => {
    if (visible) {
      cursors = []
      untrack(() => {
        if (validRange) void firstReads.refresh(query)
      })
    }
  })

  function readMore(cursor: string): void {
    cursors = [...cursors, cursor]
  }

  // Each change drops the further pages, so returning to earlier values reads them afresh.
  function setFrom(value: string): void {
    from = value
    cursors = []
  }
  function setTo(value: string): void {
    to = value
    cursors = []
  }
</script>

<div class="flex flex-col gap-4">
  <div class="grid gap-4 sm:grid-cols-3">
    <Field.Root>
      <Field.Label>開始日（UTC）</Field.Label>
      <Input type="date" bind:value={() => from, setFrom} />
    </Field.Root>
    <Field.Root>
      <Field.Label>終了日（UTC、この日を含まない）</Field.Label>
      <Input type="date" bind:value={() => to, setTo} />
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
            cursors = []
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
    <Table.Root label="使用量">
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
          {#each page.current?.groups ?? [] as group (group.key)}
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

    {#if failed}
      <ReadFailed
        title="使用量を読み込めませんでした"
        error={failed.error}
        onretry={() => (failed === first ? firstReads.refresh(query) : readAgain(failed))}
      />
    {:else if last?.current?.nextCursor}
      {@const next = last.current.nextCursor}
      <div class="flex items-center gap-3">
        <p class="text-sm text-muted-foreground">この期間のデータには続きがあります。</p>
        <Button
          variant="secondary"
          disabled={firstReads.pending(query) || first.loading}
          onclick={() => readMore(next)}>さらに読み込む</Button
        >
      </div>
    {:else if last?.current && pages.every((page) => (page.current?.groups.length ?? 0) === 0)}
      <p class="text-sm text-muted-foreground">
        {stale ? 'この期間の使用量はまだ集計されていません。' : 'この期間の使用量はありません。'}
      </p>
    {/if}
  {/if}
</div>
