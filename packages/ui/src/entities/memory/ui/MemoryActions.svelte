<script lang="ts">
  import Pencil from '@lucide/svelte/icons/pencil'
  import Trash2 from '@lucide/svelte/icons/trash-2'
  import { Button } from '#shared/ui/button/index.js'

  let {
    editId,
    describedby,
    disabled = false,
    onedit,
    onforget,
  }: {
    editId: string
    describedby: string
    disabled?: boolean
    onedit?: (() => void) | undefined
    onforget?: (() => void) | undefined
  } = $props()
</script>

{#if onedit}
  <Button
    id={editId}
    variant="ghost"
    size="icon-sm"
    class="-me-1 shrink-0 text-muted-foreground"
    aria-label="この記憶を編集"
    aria-describedby={describedby}
    title="この記憶を編集"
    {disabled}
    onclick={onedit}
  >
    <Pencil class="size-4" aria-hidden="true" strokeWidth={1.75} />
  </Button>
{/if}
{#if onforget}
  <Button
    variant="ghost"
    size="icon-sm"
    class="shrink-0 text-muted-foreground"
    aria-label="この記憶を削除"
    aria-describedby={describedby}
    aria-haspopup="dialog"
    title="この記憶を削除"
    {disabled}
    onclick={onforget}
  >
    <Trash2 class="size-4" aria-hidden="true" strokeWidth={1.75} />
  </Button>
{/if}
