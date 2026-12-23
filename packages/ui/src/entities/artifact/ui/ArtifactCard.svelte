<script lang="ts">
  import Download from '@lucide/svelte/icons/download'
  import File from '@lucide/svelte/icons/file'
  import FileCode from '@lucide/svelte/icons/file-code'
  import FileText from '@lucide/svelte/icons/file-text'
  import { Button } from '#shared/ui/button/index.js'
  import type { ArtifactMetadata } from '@kodama/agents/protocol'

  let {
    file,
    format,
    onpreview,
    ondownload,
    downloading,
    notice,
  }: {
    file: ArtifactMetadata
    format: 'HTML' | 'Markdown' | undefined
    onpreview: (() => void) | undefined
    ondownload: (() => void) | undefined
    downloading: boolean
    notice: string
  } = $props()
  const Icon = $derived(format === 'HTML' ? FileCode : format === 'Markdown' ? FileText : File)
  const size = $derived(
    file.size < 1024
      ? `${file.size} B`
      : file.size < 1024 * 1024
        ? `${Math.ceil(file.size / 1024)} KB`
        : `${(file.size / 1024 / 1024).toFixed(1)} MB`,
  )
</script>

<div class="flex w-full max-w-sm items-center gap-1 rounded-xl border bg-card pe-2">
  <button
    type="button"
    disabled={!onpreview}
    onclick={onpreview}
    class="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-3 text-start enabled:hover:bg-accent"
  >
    <span class="grid size-10 shrink-0 place-items-center rounded-lg bg-muted">
      <Icon class="size-5" strokeWidth={1.75} aria-hidden="true" />
    </span>
    <span class="min-w-0">
      {#if onpreview}<span class="sr-only">プレビュー：</span>{/if}
      <bdi class="block truncate text-sm font-semibold" title={file.filename}>{file.filename}</bdi>
      <span class="text-xs text-muted-foreground">{format ?? 'ファイル'} · {size}</span>
      {#if notice}<span role="status" class="block text-xs text-muted-foreground">
          {notice}
        </span>{/if}
    </span>
  </button>
  {#if ondownload}
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={`${file.filename}をダウンロード`}
      disabled={downloading}
      onclick={ondownload}
    >
      <Download aria-hidden="true" />
    </Button>
  {/if}
</div>
