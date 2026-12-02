<script lang="ts">
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as Select from '#shared/ui/select/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { adminAgents, usage } from '../api/admin.remote.js'
  import { defaultUsageRange, formatTime, formatUsd, usageLabel } from '../model/admin.js'

  const initial = defaultUsageRange(new Date())
  let from = $state(initial.from)
  let to = $state(initial.to)
  let groupBy: 'day' | 'agent' | 'credential' | 'model' = $state('day')

  const agents = adminAgents()
  const names = $derived(new Map((agents.current ?? []).map((a) => [a.agentId, a.displayName])))
  const report = $derived(usage({ from, to, groupBy }))
  const count = new Intl.NumberFormat('ja-JP')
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
      <Field.Label>まとめ方</Field.Label>
      <Select.Root
        name="groupBy"
        value={groupBy}
        onchange={(event) => {
          const value = event.currentTarget.value
          if (value === 'day' || value === 'agent' || value === 'credential' || value === 'model')
            groupBy = value
        }}
      >
        <Select.Item value="day">日ごと</Select.Item>
        <Select.Item value="agent">エージェントごと</Select.Item>
        <Select.Item value="credential">認証情報ごと</Select.Item>
        <Select.Item value="model">モデルごと</Select.Item>
      </Select.Root>
    </Field.Root>
  </div>

  {#if report.error}
    <Callout.Root variant="destructive">
      <Callout.Title>使用量を読めませんでした</Callout.Title>
      <Callout.Description
        >期間は 1〜366 日で、終了日は開始日より後にしてください。</Callout.Description
      >
    </Callout.Root>
  {:else if report.current?.freshness.incomplete}
    <Callout.Root>
      <Callout.Title>まだ集計しきれていません</Callout.Title>
      <Callout.Description>
        {report.current.freshness.pendingSources} / {report.current.freshness.sources}
        のエージェントが未集計か古いままです（最も古い確認 {formatTime(
          report.current.freshness.oldestCheckedAt,
        )}）。 表の値は下限で、0 は「使っていない」という意味ではありません。
      </Callout.Description>
    </Callout.Root>
  {/if}

  <Table.Root label="使用量">
    <Table.Header>
      <Table.Row>
        <Table.Head>区分</Table.Head>
        <Table.Head class="text-end">呼び出し</Table.Head>
        <Table.Head class="text-end">失敗</Table.Head>
        <Table.Head class="text-end">トークン</Table.Head>
        <Table.Head class="text-end">従量課金（カタログ価格）</Table.Head>
        <Table.Head class="text-end">サブスクリプション（API 換算の参考）</Table.Head>
        <Table.Head class="text-end">不明</Table.Head>
      </Table.Row>
    </Table.Header>
    <Table.Body>
      {#each report.current?.groups ?? [] as group (group.key)}
        <Table.Row>
          <Table.Cell>{usageLabel(group, names)}</Table.Cell>
          <Table.Cell class="text-end tabular-nums">{count.format(group.attempts)}</Table.Cell>
          <Table.Cell class="text-end tabular-nums">{count.format(group.failed)}</Table.Cell>
          <Table.Cell class="text-end tabular-nums">
            {count.format(group.reported.totalTokens + group.partial.totalTokens)}
          </Table.Cell>
          <Table.Cell class="text-end tabular-nums">
            {formatUsd(
              group.reported.payAsYouGoCatalogCostUsd + group.partial.payAsYouGoCatalogCostUsd,
            )}
          </Table.Cell>
          <Table.Cell class="text-end tabular-nums">
            {formatUsd(
              group.reported.subscriptionApiEquivalentUsd +
                group.partial.subscriptionApiEquivalentUsd,
            )}
          </Table.Cell>
          <Table.Cell class="text-end tabular-nums">{count.format(group.unknown)}</Table.Cell>
        </Table.Row>
      {/each}
    </Table.Body>
  </Table.Root>
</div>
