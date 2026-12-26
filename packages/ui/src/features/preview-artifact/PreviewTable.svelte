<script lang="ts">
  import { cn } from '#shared/lib/utils.js'

  const SHORT_CELL = 12
  let { rows, label }: { rows: string[][]; label?: string } = $props()
  const columns = $derived(rows.reduce((widest, row) => Math.max(widest, row.length), 0))
</script>

<table class="w-full border-collapse text-start text-sm tabular-nums" aria-label={label}>
  <tbody>
    {#each rows as row, i (i)}
      <tr class="even:bg-muted/40">
        {#each { length: columns }, j (j)}
          <td
            class={cn(
              'max-w-96 border px-3 py-2',
              (row[j]?.length ?? 0) <= SHORT_CELL
                ? 'whitespace-pre'
                : 'min-w-40 wrap-anywhere whitespace-pre-wrap',
              i === 0 && 'sticky top-0 bg-muted font-semibold',
            )}
          >
            {row[j]}
          </td>
        {/each}
      </tr>
    {/each}
  </tbody>
</table>
