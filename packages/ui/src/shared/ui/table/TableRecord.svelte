<script lang="ts">
  import { cn } from '#shared/lib/utils.js'
  import Row from './TableRow.svelte'
  import type { Snippet } from 'svelte'

  let { metrics = false, children }: { metrics?: boolean; children: Snippet } = $props()

  /** The link stays the control for the keyboard; the rest of its row is only a larger target. */
  function openRecord(event: MouseEvent & { currentTarget: HTMLElement }): void {
    if (!(event.target instanceof Element) || getSelection()?.isCollapsed === false) return
    if (event.target.closest('a, button, input, label, select, summary, dialog, [popover]')) return
    event.currentTarget.querySelector<HTMLElement>('[data-slot=table-record-link]')?.dispatchEvent(
      new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
      }),
    )
  }
</script>

<Row
  onclick={openRecord}
  class={cn(
    'last:*:border-b-0',
    'transition-colors has-data-[slot=table-record-link]:cursor-pointer has-data-[slot=table-record-link]:hover:bg-accent/60',
    '@max-2xl:grid @max-2xl:items-center @max-2xl:gap-x-3 @max-2xl:gap-y-1.5 @max-2xl:border-b @max-2xl:px-2 @max-2xl:py-3 @max-2xl:last:border-0',
    metrics
      ? '@max-2xl:grid-cols-2 @md:@max-2xl:grid-cols-3'
      : '@max-2xl:grid-cols-[minmax(0,1fr)_fit-content(45%)]',
  )}
>
  {@render children()}
</Row>
