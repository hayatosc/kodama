<script lang="ts" module>
  const SHORT_CELL = 12
  const NUMBER = /^[-+△▲(]?[¥$€£]?[-△▲]?(?:0|[1-9][\d,]*)(?:\.\d+)?(?:E[-+]\d+)?[%円]?\)?$/

  /** The name Excel gives a column: A to Z, then AA. */
  function columnName(index: number): string {
    const last = String.fromCodePoint(65 + (index % 26))
    return index < 26 ? last : columnName(Math.floor(index / 26) - 1) + last
  }
</script>

<script lang="ts">
  import { cn } from '#shared/lib/utils.js'

  let { rows, rowNumbers, label }: { rows: string[][]; rowNumbers?: number[]; label?: string } =
    $props()
  const columns = $derived(rows.reduce((widest, row) => Math.max(widest, row.length), 0))

  /** The first row with a name for more than one column; a title above it fills a single cell. */
  const header = $derived(
    Math.max(
      0,
      rows.findIndex((row) => row.filter(Boolean).length > 1),
    ),
  )

  /** A title above the header would be left behind, and the header would cover it. */
  const pinned = $derived(header === 0)

  function isNumber(row: number, column: number): boolean {
    return NUMBER.test(rows[row]?.[column] ?? '')
  }
  const coordinate =
    'border bg-muted px-2 text-xs font-normal whitespace-nowrap text-muted-foreground'
</script>

<table class="w-full border-collapse text-start text-sm tabular-nums" aria-label={label}>
  {#if rowNumbers}
    <thead>
      <tr>
        <td class={cn(coordinate, 'sticky start-0 top-0 z-20 w-0')}></td>
        {#each { length: columns }, j (j)}
          <th scope="col" class={cn(coordinate, 'sticky top-0 z-10 h-7 text-center')}>
            {columnName(j)}
          </th>
        {/each}
      </tr>
    </thead>
  {/if}
  <tbody>
    {#each rows as row, i (i)}
      <tr class="even:bg-muted/40">
        {#if rowNumbers}
          <th
            scope="row"
            class={cn(
              coordinate,
              'sticky start-0 w-0 text-end',
              i === header && pinned ? 'top-6.75 z-20' : 'z-10',
            )}
          >
            {rowNumbers[i]}
          </th>
        {/if}
        {#each { length: columns }, j (j)}
          <td
            class={cn(
              'max-w-96 border px-3 py-2',
              (row[j]?.length ?? 0) <= SHORT_CELL
                ? 'whitespace-pre'
                : 'min-w-40 wrap-anywhere whitespace-pre-wrap',
              (isNumber(i, j) || (i === header && isNumber(i + 1, j))) && 'text-end',
              i === header && 'bg-muted font-semibold',
              i === header && pinned && ['sticky', rowNumbers ? 'top-6.75' : 'top-0'],
            )}
          >
            {row[j]}
          </td>
        {/each}
      </tr>
    {/each}
  </tbody>
</table>
