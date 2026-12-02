<script lang="ts">
  import { Button } from '#shared/ui/button/index.js'
  import * as Table from '#shared/ui/table/index.js'
  import { adminAgents, audit } from '../api/admin.remote.js'
  import { formatTime } from '../model/admin.js'

  /** The cursors of the pages shown so far; each page starts before the previous one's last row. */
  let cursors: (number | undefined)[] = $state([undefined])

  const agents = adminAgents()
  const names = $derived(new Map((agents.current ?? []).map((a) => [a.agentId, a.displayName])))
  const pages = $derived(cursors.map((before) => audit(before === undefined ? {} : { before })))
  const last = $derived(pages.at(-1)?.current)

  /** The detail as a short line; it holds IDs, versions, and names, never secrets. */
  function detailOf(detail: Record<string, unknown>): string {
    return Object.entries(detail)
      .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(', ') : String(value)}`)
      .join('  ')
  }
</script>

<div class="flex flex-col gap-4">
  <Table.Root label="監査ログ">
    <Table.Header>
      <Table.Row>
        <Table.Head>日時</Table.Head>
        <Table.Head>操作</Table.Head>
        <Table.Head>対象</Table.Head>
        <Table.Head>由来</Table.Head>
        <Table.Head>内容</Table.Head>
      </Table.Row>
    </Table.Header>
    <Table.Body>
      {#each pages as page, index (index)}
        {#each page.current?.entries ?? [] as entry (entry.seq)}
          <Table.Row>
            <Table.Cell class="whitespace-nowrap tabular-nums">{formatTime(entry.at)}</Table.Cell>
            <Table.Cell class="mono-sm">{entry.action}</Table.Cell>
            <Table.Cell>{names.get(entry.targetId) ?? entry.targetId}</Table.Cell>
            <Table.Cell>{entry.source === 'operator' ? '操作' : 'システム'}</Table.Cell>
            <Table.Cell class="mono-xs break-all text-muted-foreground"
              >{detailOf(entry.detail)}</Table.Cell
            >
          </Table.Row>
        {/each}
      {/each}
    </Table.Body>
  </Table.Root>
  {#if last?.nextCursor}
    <div>
      <Button
        variant="secondary"
        onclick={() => (cursors = [...cursors, last.nextCursor ?? undefined])}
      >
        さらに読む
      </Button>
    </div>
  {/if}
</div>
