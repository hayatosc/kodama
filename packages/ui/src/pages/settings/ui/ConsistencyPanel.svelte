<script lang="ts">
  import { readAgain } from '#shared/lib/read-again.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import * as Empty from '#shared/ui/empty/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { adminAgents, consistency, credentials, runConsistency } from '../api/settings.remote.js'
  import { CHECKS, CHECK_WORDS, formatTime, namesOf } from '../model/admin.js'
  import { report } from '../model/feedback.js'
  import ReadFailed from './ReadFailed.svelte'

  const latest = consistency()
  const agents = adminAgents()
  const keys = credentials()
  const name = $derived(namesOf(agents.current ?? [], keys.current ?? []))
  let running = $state(false)

  const ACTION_WORDS = {
    reported: '要対応',
    removed: '削除した',
    resumed: '再開した',
    repushed: '再送した',
  } as const

  async function run(): Promise<void> {
    running = true
    try {
      await report({ done: '確認しました', failed: '確認できませんでした' }, () => runConsistency())
    } finally {
      running = false
    }
  }
</script>

<div class="flex flex-col gap-4">
  <div class="flex justify-end">
    <Button variant="secondary" disabled={running} onclick={() => void run()}>今すぐ確認</Button>
  </div>

  {#if latest.error}
    <ReadFailed
      title="確認の結果を読めませんでした"
      error={latest.error}
      onretry={() => readAgain(latest)}
    />
  {:else if latest.current === undefined}
    <p class="text-sm text-muted-foreground">読み込んでいます…</p>
  {:else if latest.current}
    {@const current = latest.current}
    {#if !current.complete}
      <Callout.Root variant={current.failed.length > 0 ? 'destructive' : 'neutral'}>
        <Callout.Title>
          {current.failed.length > 0 ? '失敗した確認があります' : '次の実行に続きがあります'}
        </Callout.Title>
        {#if current.failed.length > 0}
          <Callout.Description>
            {current.failed.map((check) => CHECK_WORDS[check]).join('、')} は次の実行で再開します。
          </Callout.Description>
        {/if}
      </Callout.Root>
    {/if}
    <p class="text-sm text-muted-foreground">
      最後の確認：{formatTime(current.finishedAt)}
    </p>
    <div class="flex flex-wrap gap-2">
      {#each CHECKS as check (check)}
        <Badge variant={current.counts[check] > 0 ? 'destructive' : 'neutral'}>
          {CHECK_WORDS[check]}
          {current.counts[check]}
        </Badge>
      {/each}
    </div>
    {#if current.findings.length > 0}
      <Table.Root label="見つかったずれ">
        <Table.Header>
          <Table.Row>
            <Table.Head>確認</Table.Head>
            <Table.Head>エージェント</Table.Head>
            <Table.Head>内容</Table.Head>
            <Table.Head>対応</Table.Head>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {#each current.findings as finding, index (index)}
            <Table.Row>
              <Table.Cell>{CHECK_WORDS[finding.check]}</Table.Cell>
              <Table.Cell>{name(finding.agentId) ?? '登録されていないエージェント'}</Table.Cell>
              <Table.Cell class="mono-xs break-all">
                {#if finding.credentialId !== undefined}
                  <span class="font-sans">{name(finding.credentialId) ?? '認証情報'}</span>
                {/if}
                {finding.detail}
              </Table.Cell>
              <Table.Cell>{ACTION_WORDS[finding.action]}</Table.Cell>
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
    {/if}
  {:else}
    <Empty.Root>
      <Empty.Title>まだ確認していません</Empty.Title>
    </Empty.Root>
  {/if}
</div>
