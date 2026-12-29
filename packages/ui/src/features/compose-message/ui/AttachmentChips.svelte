<script lang="ts">
  import FileText from '@lucide/svelte/icons/file-text'
  import X from '@lucide/svelte/icons/x'
  import { Button } from '#shared/ui/button/index.js'
  import type { DraftFile } from '../model/attachments.js'
  import type { Attachment } from 'svelte/attachments'

  let {
    files,
    onremove,
  }: {
    files: readonly DraftFile[]
    onremove: (file: DraftFile) => void
  } = $props()

  function preview(file: File): Attachment<HTMLImageElement> {
    return (image) => {
      const url = URL.createObjectURL(file)
      image.src = url
      return () => URL.revokeObjectURL(url)
    }
  }
</script>

<ul class="flex flex-wrap gap-1.5" aria-label="添付ファイル">
  {#each files as item (item)}
    <li class="flex min-w-0 items-center gap-1.5 rounded-xl bg-muted ps-2 text-sm">
      {#if 'file' in item && ['image/png', 'image/jpeg', 'image/webp'].includes(item.file.type)}
        <img {@attach preview(item.file)} alt="" class="size-8 rounded-md object-cover" />
      {:else}
        <FileText class="size-4 shrink-0" aria-hidden="true" />
      {/if}
      <span class="truncate" title={item.filename}>{item.filename}</span>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        class="rounded-full"
        aria-label={`${item.filename}を取り消す`}
        onclick={() => onremove(item)}
      >
        <X aria-hidden="true" />
      </Button>
    </li>
  {/each}
</ul>
