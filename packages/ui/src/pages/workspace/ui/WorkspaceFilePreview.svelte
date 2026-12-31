<script lang="ts">
  import ArrowLeft from '@lucide/svelte/icons/arrow-left'
  import ClipboardPlus from '@lucide/svelte/icons/clipboard-plus'
  import Download from '@lucide/svelte/icons/download'
  import Maximize2 from '@lucide/svelte/icons/maximize-2'
  import Minimize2 from '@lucide/svelte/icons/minimize-2'
  import X from '@lucide/svelte/icons/x'
  import { on } from 'svelte/events'
  import {
    ArtifactPreview,
    documentLimit,
    documentText,
    isOfficeDocument,
    PreviewControls,
  } from '#features/preview-artifact/index.js'
  import { useMount, useTimeout, watch } from '#shared/lib/effects/index.js'
  import { saveBytes } from '#shared/lib/save-file.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import { Loading, SlowLoad } from '#shared/ui/loading/index.js'
  import { Skeleton } from '#shared/ui/skeleton/index.js'
  import { downloadWorkspaceFile, previewWorkspaceFile } from '../api/workspace.remote.js'
  import type { OfficePreview, WorkspaceFileView } from '@kodama/agents/protocol'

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
  let office = $state.raw<Promise<OfficePreview | null>>()
  let error = $state<string>()
  let zoom = $state(1)
  let code = $state(false)
  let saving = $state(false)
  let saveFailed = $state(false)
  let now = $state(Date.now())
  let width = $state(60)
  let viewer: HTMLElement
  const solo = $derived(narrow || expanded)
  const metadata = $derived(file && { ...file, artifactId: file.fileId })
  const expired = $derived(file !== undefined && file.expiresAt <= now)
  const oversized = $derived(metadata !== undefined && metadata.size > documentLimit(metadata))
  const text = $derived(metadata && bytes ? documentText(metadata, bytes) : undefined)
  const maxTimerDelay = 2_147_483_647
  useTimeout(
    () => (now = Date.now()),
    () => (file === undefined || expired ? null : Math.min(maxTimerDelay, file.expiresAt - now)),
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
    return stop
  })
  async function load(current: WorkspaceFileView): Promise<void> {
    const { fileId } = current
    error = undefined
    if (isOfficeDocument({ ...current, artifactId: fileId })) {
      office = previewWorkspaceFile({ workspaceId, fileId })
      office.catch(() => undefined)
    }
    try {
      bytes = (await downloadWorkspaceFile({ workspaceId, fileId }))?.bytes ?? null
      if (bytes === null) error = 'ファイルは削除されたか、保存期限が切れています'
    } catch {
      error = 'ファイルを読み込めませんでした'
    }
  }
  watch(
    () => (active ? file?.fileId : undefined),
    () => {
      if (!active || file === undefined || expired || oversized || bytes) return
      const current = file
      queueMicrotask(() => void load(current))
    },
  )
  async function save(current: WorkspaceFileView): Promise<void> {
    saving = true
    saveFailed = false
    try {
      const data =
        bytes ?? (await downloadWorkspaceFile({ workspaceId, fileId: current.fileId }))?.bytes
      if (!data) {
        saveFailed = true
        return
      }
      saveBytes(data, current.filename)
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
  <header class="flex min-h-16 shrink-0 flex-wrap items-center gap-1 border-b px-3 py-2 sm:px-4">
    {#if narrow}
      <Button variant="ghost" size="icon-sm" aria-label="会話に戻る" onclick={onclose}>
        <ArrowLeft aria-hidden="true" />
      </Button>
    {/if}
    <h2 class="min-w-0 flex-1 truncate px-1 text-sm font-semibold" title={file?.filename}>
      {file?.filename ?? '資料'}
    </h2>
    {#if file && metadata && !expired}
      {#if bytes}
        <PreviewControls file={metadata} {bytes} {text} bind:zoom bind:code />
      {/if}
      {#if !disabled}
        <Button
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
      <p role="alert" class="text-sm">
        ファイルを開けませんでした。削除されたか、保存期限が切れた可能性があります。
      </p>
      <Button variant="secondary" size="sm" onclick={onretry}>再読み込み</Button>
    </div>
  {:else if expired}
    <p role="status" class="m-auto text-sm text-muted-foreground">保存期限が切れています</p>
  {:else if metadata}
    <section
      class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      aria-label="ファイルプレビュー"
    >
      {#if oversized}
        <p role="status" class="m-auto p-5 text-sm">
          プレビューの上限を超えています。ダウンロードして確認してください。
        </p>
      {:else if error}
        <div class="m-auto flex flex-col items-center gap-4 p-5">
          <p role="alert" class="text-sm">{error}</p>
          <Button variant="secondary" size="sm" onclick={() => file && void load(file)}>
            再読み込み
          </Button>
        </div>
      {:else if bytes}
        <ArtifactPreview
          file={metadata}
          {bytes}
          {text}
          {office}
          {zoom}
          {code}
          onretry={() => file && void load(file)}
        />
      {:else}
        <div role="status" class="m-6 flex flex-1 flex-col">
          <span class="sr-only">ファイルを読み込んでいます…</span>
          <SlowLoad onretry={() => file && load(file)}><Skeleton class="flex-1" /></SlowLoad>
        </div>
      {/if}
    </section>
  {:else}
    <Loading class="m-auto" label="ファイルを読み込んでいます…" {onretry} />
  {/if}
</section>
