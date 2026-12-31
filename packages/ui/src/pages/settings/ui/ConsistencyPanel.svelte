<script lang="ts">
  import { adminAgents } from '#features/manage-agent/api/agent-management.remote.js'
  import { answerWithin, LONG_ANSWER_MS } from '#shared/api/answer-within.js'
  import { readAgain } from '#shared/api/read-again.js'
  import { formatDayTime } from '#shared/lib/dates.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Empty from '#shared/ui/empty/index.js'
  import { Loading } from '#shared/ui/loading/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { consistency, providerCatalog, runConsistency } from '../api/settings.remote.js'
  import { CHECKS, CHECK_WORDS, findingWords, namesOf } from '../model/admin.js'
  import { report } from '../model/feedback.js'
  import { consistencyReads } from '../model/settings-reads.js'
  import ReadFailed from './ReadFailed.svelte'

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
          refused: 'チェックできませんでした',
          unknown: 'チェックが完了したか分かりません',
        },
        () => answerWithin(runConsistency(), LONG_ANSWER_MS),
      )
      await onsettled()
    } finally {
      running = false
    }
  }
</script>

<div class="flex flex-col gap-4">
  <div class="flex flex-wrap items-center gap-3">
    {#if latest.current && !latest.error}
      <p class="flex min-w-0 flex-1 flex-wrap gap-x-1.5 text-sm text-muted-foreground">
        最終チェック
        <time
          class="whitespace-nowrap tabular-nums"
          datetime={new Date(latest.current.finishedAt).toISOString()}
        >
          {formatDayTime(latest.current.finishedAt)}
        </time>
      </p>
    {/if}
    <Button variant="secondary" class="ms-auto" disabled={running} onclick={() => void run()}>
      {running ? 'チェック中…' : '今すぐチェック'}
    </Button>
  </div>

  {#if latest.error}
    <ReadFailed
      title="チェック結果を読み込めませんでした"
      error={latest.error}
      onretry={() => consistencyReads.refresh()}
    />
  {:else if latest.current === undefined}
    <Loading label="チェック結果を読み込んでいます…" onretry={() => readAgain(latest)} />
  {:else if latest.current}
    {const current = $derived(latest.current)}
    {#if !current.complete}
      <Callout.Root variant={current.failed.length > 0 ? 'destructive' : 'neutral'}>
        <Callout.Title>
          {current.failed.length > 0
            ? '確認できなかった項目があります'
            : '一部のチェックが終わっていません'}
        </Callout.Title>
        {#if current.failed.length > 0}
          <Callout.Description>
            {current.failed
              .map((check) => CHECK_WORDS[check])
              .join('、')}を確認できませんでした。「今すぐチェック」でやり直してください。
          </Callout.Description>
        {/if}
      </Callout.Root>
    {/if}
    {const found = $derived(
      CHECKS.filter((check) => !current.failed.includes(check) && current.counts[check] > 0),
    )}
    <div class="flex flex-wrap gap-2 empty:hidden">
      {#each found as check (check)}
        <Badge variant="destructive">
          {CHECK_WORDS[check]}
          {current.counts[check]}件
        </Badge>
      {/each}
    </div>
    {#if current.findings.length > 0}
      <Table.Records
        label="検出された不整合"
        columns={[
          { label: 'チェック', class: 'w-[26%]' },
          { label: 'エージェント', class: 'w-[22%]' },
          '内容',
          { label: '対応', class: 'w-24' },
        ]}
      >
        {#each current.findings as finding, index (index)}
          <Table.Record>
            <Table.RecordCell kind="title">{CHECK_WORDS[finding.check]}</Table.RecordCell>
            <Table.RecordCell label="エージェント">
              {name(finding.agentId) ??
                (finding.facts?.agentStatus === 'unregistered'
                  ? '未登録のエージェント'
                  : '名前を取得できません')}
            </Table.RecordCell>
            <Table.RecordCell label="内容">{findingWords(finding, providerNames)}</Table.RecordCell>
            <Table.RecordCell kind="status">{ACTION_WORDS[finding.action]}</Table.RecordCell>
          </Table.Record>
        {/each}
      </Table.Records>
    {:else if current.complete}
      <p class="text-sm text-muted-foreground">不整合は見つかりませんでした。</p>
    {/if}
  {:else}
    <Empty.Root>
      <Empty.Title>まだチェックしていません</Empty.Title>
      <Empty.Description>
        設定の未適用や再ログインが必要な認証情報などを調べ、直せるものは自動で直します。
      </Empty.Description>
    </Empty.Root>
  {/if}
</div>
