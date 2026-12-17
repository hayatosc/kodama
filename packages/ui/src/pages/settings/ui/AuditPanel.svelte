<script lang="ts">
  import { adminAgents } from '#features/manage-agent/api/agent-management.remote.js'
  import { readAgain } from '#shared/api/read-again.js'
  import { watch } from '#shared/lib/effects/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { audit, credentials } from '../api/settings.remote.js'
  import { auditAction, auditDetail, auditTarget, formatTime, namesOf } from '../model/admin.js'
  import { firstAuditReads } from '../model/settings-reads.js'
  import ReadFailed from './ReadFailed.svelte'

  let { visibleRevision }: { visibleRevision: number | undefined } = $props()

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
  const failed = $derived(pages.find((page) => page.error !== undefined))
</script>

<div class="flex flex-col gap-4">
  <Table.Root label="監査ログ" class="@max-sm:block">
    <Table.Header class="@max-sm:hidden">
      <Table.Row>
        <Table.Head>日時</Table.Head>
        <Table.Head>操作</Table.Head>
        <Table.Head>対象</Table.Head>
        <Table.Head>変更元</Table.Head>
        <Table.Head>内容</Table.Head>
      </Table.Row>
    </Table.Header>
    <Table.Body class="@max-sm:block">
      {#each pages as page, index (index)}
        {#each page.current?.entries ?? [] as entry (entry.seq)}
          {@const actionWord = auditAction(entry.action)}
          <Table.Row
            class="@max-sm:mb-3 @max-sm:flex @max-sm:flex-col @max-sm:gap-1 @max-sm:rounded-xl @max-sm:border @max-sm:p-3 @max-sm:hover:bg-transparent"
          >
            <Table.Cell
              class="whitespace-nowrap tabular-nums @max-sm:flex @max-sm:flex-col @max-sm:gap-0.5 @max-sm:border-0 @max-sm:p-0 @max-sm:whitespace-normal"
              ><span class="hidden @max-sm:block @max-sm:text-xs @max-sm:text-muted-foreground"
                >日時</span
              ><span>{formatTime(entry.at)}</span></Table.Cell
            >
            <Table.Cell
              class="whitespace-nowrap @max-sm:flex @max-sm:flex-col @max-sm:gap-0.5 @max-sm:border-0 @max-sm:p-0 @max-sm:whitespace-normal"
              ><span class="hidden @max-sm:block @max-sm:text-xs @max-sm:text-muted-foreground"
                >操作</span
              ><span class="flex flex-col gap-0.5"
                ><span>{actionWord}</span>{#if actionWord !== entry.action}<span
                    class="mono-xs text-muted-foreground">{entry.action}</span
                  >{/if}</span
              ></Table.Cell
            >
            <Table.Cell
              class="whitespace-nowrap @max-sm:flex @max-sm:flex-col @max-sm:gap-0.5 @max-sm:border-0 @max-sm:p-0 @max-sm:whitespace-normal"
              ><span class="hidden @max-sm:block @max-sm:text-xs @max-sm:text-muted-foreground"
                >対象</span
              ><span>{auditTarget(entry, name)}</span></Table.Cell
            >
            <Table.Cell
              class="whitespace-nowrap @max-sm:flex @max-sm:flex-col @max-sm:gap-0.5 @max-sm:border-0 @max-sm:p-0 @max-sm:whitespace-normal"
              ><span class="hidden @max-sm:block @max-sm:text-xs @max-sm:text-muted-foreground"
                >変更元</span
              ><span>{entry.source === 'operator' ? '手動' : 'システム'}</span></Table.Cell
            >
            <Table.Cell
              class="mono-xs min-w-64 break-all text-muted-foreground @max-sm:flex @max-sm:min-w-0 @max-sm:flex-col @max-sm:gap-0.5 @max-sm:border-0 @max-sm:p-0 @max-sm:font-sans @max-sm:whitespace-normal"
              ><span class="hidden @max-sm:block @max-sm:text-xs @max-sm:text-muted-foreground"
                >内容</span
              ><span class="mono-xs">{auditDetail(entry.detail, name)}</span></Table.Cell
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
