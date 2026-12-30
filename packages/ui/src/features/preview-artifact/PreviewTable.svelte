<script lang="ts" module>
  const SHORT_CELL = 12
  const NUMBER = /^[-+△▲(]?[¥$€£]?[-△▲]?(?:0|[1-9][\d,]*)(?:\.\d+)?[%円]?\)?$/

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

  function isNumber(row: number, column: number): boolean {
    return NUMBER.test(rows[row]?.[column] ?? '')
  }
  const coordinate = 'border bg-muted px-2 text-xs font-normal text-muted-foreground'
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
              i === 0 ? 'top-6.75 z-20' : 'z-10',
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
              (isNumber(i, j) || (i === 0 && isNumber(1, j))) && 'text-end',
              i === 0 && 'sticky bg-muted font-semibold',
              i === 0 && (rowNumbers ? 'top-6.75' : 'top-0'),
            )}
          >
            {row[j]}
          </td>
        {/each}
      </tr>
    {/each}
  </tbody>
</table>
