<script lang="ts">
  import ArrowLeft from '@lucide/svelte/icons/arrow-left'
  import ClipboardPlus from '@lucide/svelte/icons/clipboard-plus'
  import Download from '@lucide/svelte/icons/download'
  import Maximize2 from '@lucide/svelte/icons/maximize-2'
  import Minimize2 from '@lucide/svelte/icons/minimize-2'
  import X from '@lucide/svelte/icons/x'
  import { on } from 'svelte/events'
  import { previewLimit, artifactFormat } from '#entities/artifact/index.js'
  import { ArtifactPreview } from '#features/preview-artifact/index.js'
  import { useMount, watch } from '#shared/lib/effects/index.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import { downloadWorkspaceFile } from '../api/workspace.remote.js'
  import type { WorkspaceFileView } from '@kodama/agents/protocol'

  let {
    workspaceId,
    file,
    active,
    narrow,
    expanded = $bindable(false),
    failed,
    disabled,
    onclose,
    onretry,
    onrequest,
  }: {
    workspaceId: string
    file: WorkspaceFileView | undefined
    active: boolean
    narrow: boolean
    expanded: boolean
    failed: boolean
    disabled: boolean
    onclose: () => void
    onretry: () => void
    onrequest: (file: WorkspaceFileView) => void
  } = $props()

  let bytes = $state.raw<Uint8Array | null | undefined>()
  let error = $state<string>()
  let saving = $state(false)
  let saveFailed = $state(false)
  let now = $state(Date.now())
  let width = $state(60)
  let viewer: HTMLElement
  const solo = $derived(narrow || expanded)
  const metadata = $derived(file && { ...file, artifactId: file.fileId })
  const expired = $derived(file !== undefined && file.expiresAt <= now)
  const oversized = $derived(
    metadata !== undefined && metadata.size > previewLimit(artifactFormat(metadata)),
  )

  function resize(value: number): void {
    width = Math.min(65, Math.max(35, Math.round(value)))
  }
  function adjust(event: KeyboardEvent): void {
    switch (event.key) {
      case 'ArrowLeft':
        resize(width + 2)
        break
      case 'ArrowRight':
        resize(width - 2)
        break
      case 'Home':
        resize(35)
        break
      case 'End':
        resize(65)
        break
      default:
        return
    }
    event.preventDefault()
  }
  function leave(): void {
    if (expanded && !narrow) expanded = false
    else onclose()
  }
  watch(
    () => active,
    (shown) => {
      if (shown) viewer?.focus({ preventScroll: true })
    },
  )
  useMount(() => {
    const stop = on(window, 'keydown', (event) => {
      if (
        !active ||
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        document.querySelector(':modal, :popover-open')
      )
        return
      event.preventDefault()
      leave()
    })
    const timer = setInterval(() => (now = Date.now()), 1000)
    return () => {
      stop()
      clearInterval(timer)
    }
  })
  watch(
    () => (active ? file?.fileId : undefined),
    (fileId) => {
      if (fileId === undefined || expired || oversized || bytes != null) return
      let cancelled = false
      void downloadWorkspaceFile({ workspaceId, fileId })
        .then((result) => {
          if (cancelled) return
          bytes = result
          error = result === null ? 'ファイルを利用できません' : undefined
        })
        .catch(() => {
          if (!cancelled) error = 'ファイルを読み込めませんでした'
        })
      return () => {
        cancelled = true
      }
    },
  )
  async function save(current: WorkspaceFileView): Promise<void> {
    saving = true
    saveFailed = false
    try {
      const data = bytes ?? (await downloadWorkspaceFile({ workspaceId, fileId: current.fileId }))
      if (!data) {
        saveFailed = true
        return
      }
      const url = URL.createObjectURL(
        new Blob([new Uint8Array(data)], { type: 'application/octet-stream' }),
      )
      const link = document.createElement('a')
      link.href = url
      link.download = current.filename
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch {
      saveFailed = true
    } finally {
      saving = false
    }
  }
</script>

<section
  bind:this={viewer}
  tabindex="-1"
  aria-label="資料ビューア"
  inert={!active}
  class={cn(
    'relative flex h-full min-w-0 shrink-0 flex-col bg-background outline-none',
    !active && 'invisible absolute inset-y-0 inset-e-0',
    !solo && 'border-s',
  )}
  style:width={solo ? '100%' : `${width}%`}
>
  {#if !solo}
    <button
      type="button"
      aria-label="資料の幅を調整"
      title="ドラッグまたは左右キーで幅を調整、ダブルクリックで元に戻す"
      class="absolute inset-y-0 inset-s-0 z-10 flex w-3 -translate-x-1/2 cursor-col-resize touch-none items-center justify-center focus-visible:outline-ring"
      onpointerdown={(event) => {
        if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onpointermove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          resize(100 * (1 - event.clientX / window.innerWidth))
      }}
      onkeydown={adjust}
      ondblclick={() => resize(60)}
    >
      <span class="h-10 w-1 rounded-full bg-border"></span>
    </button>
  {/if}
  <header class="flex h-16 shrink-0 items-center gap-1 border-b px-3 sm:px-4">
    {#if narrow}
      <Button variant="ghost" size="icon-sm" aria-label="会話に戻る" onclick={onclose}>
        <ArrowLeft aria-hidden="true" />
      </Button>
    {/if}
    <h2 class="min-w-0 flex-1 truncate px-1 text-sm font-semibold" title={file?.filename}>
      {file?.filename ?? '資料'}
    </h2>
    {#if file && !expired}
      {#if !disabled}
        <Button
          variant="secondary"
          size="sm"
          class="rounded-full"
          aria-label="このファイルについて依頼"
          onclick={() => file && onrequest(file)}
        >
          <ClipboardPlus aria-hidden="true" />依頼
        </Button>
      {/if}
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="ダウンロード"
        disabled={saving}
        onclick={() => file && void save(file)}
      >
        <Download aria-hidden="true" />
      </Button>
    {/if}
    {#if !narrow}
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={expanded ? '分割表示に戻す' : '資料を全画面表示'}
        onclick={() => (expanded = !expanded)}
      >
        {#if expanded}<Minimize2 aria-hidden="true" />{:else}<Maximize2 aria-hidden="true" />{/if}
      </Button>
      <Button variant="ghost" size="icon-sm" aria-label="ファイルを閉じる" onclick={onclose}>
        <X aria-hidden="true" />
      </Button>
    {/if}
  </header>
  {#if saveFailed}
    <p role="alert" class="p-3 text-sm text-destructive">ファイルを保存できませんでした</p>
  {/if}
  {#if failed}
    <div class="m-auto flex flex-col items-center gap-4 p-5">
      <p role="alert" class="text-sm">ファイルは削除されたか利用できません</p>
      <Button variant="secondary" size="sm" onclick={onretry}>再読み込み</Button>
    </div>
  {:else if expired}
    <p role="status" class="m-auto text-sm text-muted-foreground">保存期限が切れています</p>
  {:else if metadata}
    <section
      class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      aria-label="ファイルプレビュー"
    >
      <ArtifactPreview
        file={metadata}
        {bytes}
        loading={!oversized && bytes === undefined && !error}
        {error}
      />
    </section>
  {:else}
    <p role="status" class="m-auto text-sm text-muted-foreground">ファイルを読み込んでいます…</p>
  {/if}
</section>
