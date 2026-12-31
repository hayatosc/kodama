<script lang="ts">
  import CalendarPlus from '@lucide/svelte/icons/calendar-plus'
  import Download from '@lucide/svelte/icons/download'
  import File from '@lucide/svelte/icons/file'
  import FileCode from '@lucide/svelte/icons/file-code'
  import FileText from '@lucide/svelte/icons/file-text'
  import { joinFacts } from '#shared/lib/facts.js'
  import { Button } from '#shared/ui/button/index.js'
  import { formatFileSize, isCalendar, officeFormat, type ArtifactFormat } from '../index.js'
  import type { ArtifactMetadata } from '@kodama/agents/protocol'

  let {
    file,
    format,
    onpreview,
    ondownload,
    downloading,
    notice,
    thumbnail,
  }: {
    file: ArtifactMetadata
    format: ArtifactFormat | undefined
    thumbnail?: string
    onpreview: (() => void) | undefined
    ondownload: (() => void) | undefined
    downloading: boolean
    notice: string
  } = $props()
  const Icon = $derived(
    isCalendar(file)
      ? CalendarPlus
      : format === 'HTML'
        ? FileCode
        : format === 'Markdown' || format === 'PDF' || format === 'CSV' || format === 'テキスト'
          ? FileText
          : File,
  )
</script>

<div class="relative w-full max-w-sm overflow-hidden rounded-xl border bg-card">
  <button
    type="button"
    disabled={!onpreview}
    onclick={onpreview}
    class="block w-full p-0 text-start enabled:hover:bg-accent"
  >
    {#if thumbnail}
      <img
        src={thumbnail}
        alt=""
        class="h-44 w-full border-b bg-muted object-contain"
        onerror={(event) => event.currentTarget.setAttribute('hidden', '')}
      />
    {/if}
    <span class="flex items-center gap-3 p-3 pe-14">
      <span class="grid size-10 shrink-0 place-items-center rounded-lg bg-muted">
        <Icon class="size-5" strokeWidth={1.75} aria-hidden="true" />
      </span>
      <span class="min-w-0">
        {#if onpreview}<span class="sr-only">プレビュー：</span>{/if}
        <bdi class="block truncate text-sm font-semibold" title={file.filename}>
          {file.filename}
        </bdi>
        <span class="text-xs text-muted-foreground">
          {joinFacts([
            isCalendar(file) ? 'カレンダー' : (format ?? officeFormat(file) ?? 'ファイル'),
            formatFileSize(file.size),
          ])}
        </span>
        {#if notice}
          <span role="status" class="block text-xs text-muted-foreground">
            {notice}
          </span>
        {/if}
      </span>
    </span>
  </button>
  {#if ondownload}
    <Button
      class="absolute inset-e-2 bottom-4"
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
