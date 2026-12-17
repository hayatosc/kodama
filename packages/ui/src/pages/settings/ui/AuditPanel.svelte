<script lang="ts">
  import { watch } from '#shared/lib/effects/index.js'
  import { readAgain } from '#shared/lib/read-again.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { adminAgents, audit, credentials } from '../api/settings.remote.js'
  import { auditDetail, auditTarget, formatTime, namesOf } from '../model/admin.js'
  import { firstAuditReads } from '../model/settings-reads.js'
  import ReadFailed from './ReadFailed.svelte'

  let { visibleRevision }: { visibleRevision: number | undefined } = $props()

  /** The cursors of the pages shown so far; each page starts before the previous one's last row. */
  // Older cursors belong to the previous first page, not to its refreshed boundary.
  let cursors: (number | undefined)[] = $derived.by(() => {
    void visibleRevision
    return [undefined]
  })

  const first = audit({})
  watch(
    () => visibleRevision,
    (revision) => {
      if (revision !== undefined) void firstAuditReads.refresh()
    },
  )

  const agents = adminAgents()
  const keys = credentials()
  const name = $derived(namesOf(agents.current ?? [], keys.current ?? []))
  const pages = $derived(
    cursors.map((before) => (before === undefined ? first : audit({ before }))),
  )
  const last = $derived(pages.at(-1))
  /** The first page that could not be read; later pages wait until it is read again. */
  const failed = $derived(pages.find((page) => page.error !== undefined))
</script>

<div class="flex flex-col gap-4">
  <Table.Root label="監査ログ">
    <Table.Header>
      <Table.Row>
        <Table.Head>日時</Table.Head>
        <Table.Head>操作</Table.Head>
        <Table.Head>対象</Table.Head>
        <Table.Head>変更元</Table.Head>
        <Table.Head>内容</Table.Head>
      </Table.Row>
    </Table.Header>
    <Table.Body>
      {#each pages as page, index (index)}
        {#each page.current?.entries ?? [] as entry (entry.seq)}
          <Table.Row>
            <Table.Cell class="whitespace-nowrap tabular-nums">{formatTime(entry.at)}</Table.Cell>
            <Table.Cell class="mono-sm whitespace-nowrap">{entry.action}</Table.Cell>
            <Table.Cell class="whitespace-nowrap">{auditTarget(entry, name)}</Table.Cell>
            <Table.Cell class="whitespace-nowrap"
              >{entry.source === 'operator' ? '手動' : 'システム'}</Table.Cell
            >
            <Table.Cell class="mono-xs min-w-64 break-all text-muted-foreground"
              >{auditDetail(entry.detail, name)}</Table.Cell
            >
          </Table.Row>
        {/each}
      {/each}
    </Table.Body>
  </Table.Root>
  {#if failed}
    <ReadFailed
      title="監査ログを読み込めませんでした"
      error={failed.error}
      onretry={() => (failed === first ? firstAuditReads.refresh() : readAgain(failed))}
    />
  {:else if last?.current?.nextCursor}
    {@const next = last.current.nextCursor}
    <div>
      <Button
        variant="secondary"
        disabled={firstAuditReads.pending() || first.loading}
        onclick={() => (cursors = [...cursors, next])}>さらに読み込む</Button
      >
    </div>
  {:else if last?.current && pages.every((page) => (page.current?.entries.length ?? 0) === 0)}
    <p class="text-sm text-muted-foreground">まだ記録はありません。</p>
  {/if}
</div>
