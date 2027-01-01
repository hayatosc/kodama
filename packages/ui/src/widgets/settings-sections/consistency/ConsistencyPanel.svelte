<script lang="ts">
  import { adminAgents } from '#features/manage-agent/api/agent-management.remote.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Empty from '#shared/ui/empty/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { consistency, providerCatalog, runConsistency } from '../api/settings.remote.js'
  import { CHECKS, CHECK_WORDS, findingWords, formatTime, namesOf } from '../model/admin.js'
  import { report } from '../model/feedback.js'
  import { consistencyReads } from '../model/settings-reads.js'
  import ReadFailed from '../ui/ReadFailed.svelte'

  let { onsettled }: { onsettled: () => Promise<void> } = $props()

  const latest = consistency()
  const agents = adminAgents()
  const catalog = providerCatalog()
  const providerNames = $derived(
    new Map((catalog.current?.providers ?? []).map((entry) => [entry.id, entry.name])),
  )
  const name = $derived(namesOf(agents.current ?? [], []))
  let running = $state(false)

  const ACTION_WORDS = {
    reported: '要対応',
    resumed: '再開済み',
    repushed: '再適用済み',
  } as const

  async function run(): Promise<void> {
    running = true
    try {
      await report(
        {
          done: 'チェックしました',
          refused: 'チェックできませんでした',
          unknown: 'チェックが完了したか分かりません',
        },
        () => runConsistency(),
      )
      await onsettled()
    } finally {
      running = false
    }
  }
</script>

<div class="flex flex-col gap-4">
  <div class="flex justify-end">
    <Button variant="secondary" disabled={running} onclick={() => void run()}>
      今すぐチェック
    </Button>
  </div>

  {#if latest.error}
    <ReadFailed
      title="チェック結果を読み込めませんでした"
      error={latest.error}
      onretry={() => consistencyReads.refresh()}
    />
  {:else if latest.current === undefined}
    <p class="text-sm text-muted-foreground">読み込み中…</p>
  {:else if latest.current}
    {const current = $derived(latest.current)}
    {#if !current.complete}
      <Callout.Root variant={current.failed.length > 0 ? 'destructive' : 'neutral'}>
        <Callout.Title>
          {current.failed.length > 0
            ? '失敗したチェックがあります'
            : '一部のチェックが終わっていません'}
        </Callout.Title>
        {#if current.failed.length > 0}
          <Callout.Description>
            {current.failed.map((check) => CHECK_WORDS[check]).join('、')}
          </Callout.Description>
        {/if}
      </Callout.Root>
    {/if}
    <p class="text-sm text-muted-foreground">最終チェック：{formatTime(current.finishedAt)}</p>
    <div class="flex flex-wrap gap-2">
      {#each CHECKS as check (check)}
        {const failed = $derived(current.failed.includes(check))}
        <Badge variant={failed || current.counts[check] > 0 ? 'destructive' : 'neutral'}>
          {CHECK_WORDS[check]}
          {failed ? '不明' : current.counts[check]}
        </Badge>
      {/each}
    </div>
    {#if current.findings.length > 0}
      <Table.Root label="検出された不整合" class="@max-sm:block">
        <Table.Header class="@max-sm:hidden">
          <Table.Row>
            <Table.Head>チェック</Table.Head>
            <Table.Head>エージェント</Table.Head>
            <Table.Head>内容</Table.Head>
            <Table.Head>対応</Table.Head>
          </Table.Row>
        </Table.Header>
        <Table.Body class="@max-sm:flex @max-sm:flex-col @max-sm:gap-3">
          {#each current.findings as finding, index (index)}
            <Table.Row class="@max-sm:block @max-sm:rounded-xl @max-sm:border @max-sm:p-4">
              <Table.Cell class="whitespace-nowrap @max-sm:block @max-sm:border-0 @max-sm:p-0">
                <span class="hidden text-xs text-muted-foreground @max-sm:block">チェック</span>
                {CHECK_WORDS[finding.check]}
              </Table.Cell>
              <Table.Cell
                class="whitespace-nowrap @max-sm:block @max-sm:border-0 @max-sm:p-0 @max-sm:pt-1"
              >
                <span class="hidden text-xs text-muted-foreground @max-sm:block">エージェント</span>
                {name(finding.agentId) ??
                  (finding.facts?.agentStatus === 'unregistered'
                    ? '未登録のエージェント'
                    : '名前を取得できません')}
              </Table.Cell>
              <Table.Cell
                class="min-w-64 @max-sm:block @max-sm:min-w-0 @max-sm:border-0 @max-sm:p-0 @max-sm:pt-1"
              >
                <span class="hidden text-xs text-muted-foreground @max-sm:block">内容</span>
                {findingWords(finding, providerNames)}
              </Table.Cell>
              <Table.Cell
                class="whitespace-nowrap @max-sm:block @max-sm:border-0 @max-sm:p-0 @max-sm:pt-1"
              >
                <span class="hidden text-xs text-muted-foreground @max-sm:block">対応</span>
                {ACTION_WORDS[finding.action]}
              </Table.Cell>
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
    {:else if current.complete}
      <p class="text-sm text-muted-foreground">不整合は見つかりませんでした。</p>
    {/if}
  {:else}
    <Empty.Root>
      <Empty.Title>まだチェックしていません</Empty.Title>
    </Empty.Root>
  {/if}
</div>
