<script lang="ts">
  import Download from '@lucide/svelte/icons/download'
  import Maximize from '@lucide/svelte/icons/maximize'
  import Minimize from '@lucide/svelte/icons/minimize'
  import { ArtifactCard, artifactFormat, imageTypes, isImage } from '#entities/artifact/index.js'
  import { useTimeout } from '#shared/lib/effects/index.js'
  import { saveBytes } from '#shared/lib/save-file.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import { Skeleton } from '#shared/ui/skeleton/index.js'
  import ArtifactPreview from './ArtifactPreview.svelte'
  import { documentLimit, documentText, isOfficeDocument } from './document.js'
  import { displayImage } from './image.js'
  import PreviewControls from './PreviewControls.svelte'
  import type { LoadArtifact, PreviewOffice } from './index.js'
  import type { ArtifactMetadata } from '@kodama/agents/protocol'

  let {
    file,
    agentId,
    load,
    previewOffice,
  }: {
    file: ArtifactMetadata
    agentId: string
    load: LoadArtifact
    previewOffice?: PreviewOffice
  } = $props()
  const NOTICE_DAYS = 7
  let open = $state(false)
  let expanded = $state(false)
  let code = $state(false)
  let downloading = $state(false)
  let error = $state('')
  let unavailable = $state(false)
  let request = $state.raw<Promise<Uint8Array | null>>()
  let officeRequest = $state.raw<ReturnType<PreviewOffice>>()
  const format = $derived(artifactFormat(file))
  const office = $derived(previewOffice !== undefined && isOfficeDocument(file))
  const previewable = $derived(format !== undefined || office)
  const limit = $derived(documentLimit(file))
  const oversized = $derived(file.size > limit)
  let thumbnail = $state<string>()
  let imageRequest: Promise<Uint8Array | null> | undefined
  let zoom = $state(1)

  function loadThumbnail(node: Element) {
    if (expired || unavailable || oversized || !isImage(format)) return
    const type = imageTypes[format]
    let disposed = false
    let url: string | undefined
    const observer = new IntersectionObserver(([entry]) => {
      if (disposed || !entry?.isIntersecting) return
      observer.disconnect()
      imageRequest = read()
      void imageRequest
        .then(async (bytes) => {
          if (disposed || !bytes || bytes.length > limit) return
          const blob = await displayImage(bytes, type, true)
          if (disposed) return
          url = URL.createObjectURL(blob)
          thumbnail = url
        })
        .catch(() => {
          if (!disposed) thumbnail = undefined
        })
        .finally(() => {
          if (!disposed) imageRequest = undefined
        })
    })
    observer.observe(node)
    return () => {
      disposed = true
      observer.disconnect()
      if (url) URL.revokeObjectURL(url)
      thumbnail = undefined
      imageRequest = undefined
    }
  }

  let checkedAt = $state(Date.now())
  const expired = $derived(file.expiresAt <= checkedAt)
  const daysLeft = $derived(Math.ceil((file.expiresAt - checkedAt) / 86_400_000))
  const maxTimerDelay = 2_147_483_647
  useTimeout(
    () => (checkedAt = Date.now()),
    () => (expired ? null : Math.min(maxTimerDelay, file.expiresAt - checkedAt)),
  )
  const notice = $derived(
    expired
      ? '保存期限が切れています'
      : unavailable
        ? 'ファイルは削除されたか、保存期限が切れています'
        : error ||
          (oversized && previewable
            ? 'プレビューの上限を超えています'
            : daysLeft <= NOTICE_DAYS
              ? `あと${daysLeft}日で削除されます`
              : ''),
  )

  async function read() {
    const bytes = await load({ agentId, artifactId: file.artifactId })
    if (bytes === null) unavailable = true
    return bytes
  }

  function preview() {
    code = false
    expanded = false
    error = ''
    zoom = 1
    request = imageRequest ?? read()
    officeRequest = office ? previewOffice?.({ agentId, artifactId: file.artifactId }) : undefined
    officeRequest?.catch(() => undefined)
    open = true
  }

  async function download() {
    downloading = true
    error = ''
    try {
      const bytes = await (imageRequest ?? read())
      if (bytes) saveBytes(bytes, file.filename)
    } catch {
      error = 'ダウンロードできませんでした'
    } finally {
      downloading = false
    }
  }
</script>

<div class="w-full max-w-sm" {@attach loadThumbnail}>
  <ArtifactCard
    {thumbnail}
    {file}
    {format}
    {notice}
    {downloading}
    onpreview={previewable && !expired && !unavailable && !oversized ? preview : undefined}
    ondownload={expired || unavailable ? undefined : download}
  />
</div>

<Dialog.Root bind:open>
  <Dialog.Content
    presentation="large"
    class={cn(
      expanded
        ? 'md:m-0 md:size-full md:max-h-full md:max-w-full md:rounded-none'
        : 'md:h-[90dvh] md:max-h-[90dvh] md:w-[92vw] md:max-w-[1200px]',
    )}
    onclose={() => (request = undefined)}
  >
    {#if expired && request}
      {@render header()}
      <p role="status" class="m-auto">{notice}</p>
    {:else if request}
      {#await request}
        {@render header()}
        <Skeleton class="m-6 flex-1" />
      {:then bytes}
        {const text = $derived(bytes ? documentText(file, bytes) : undefined)}
        {@render header(bytes, text)}
        {#if !bytes}
          <p role="status" class="m-auto">{notice}</p>
        {:else}
          <ArtifactPreview
            {file}
            {bytes}
            {text}
            office={officeRequest}
            {zoom}
            {code}
            onretry={preview}
          />
        {/if}
      {:catch}
        {@render header()}
        <div class="m-auto text-center">
          <p role="alert" class="mb-3">ファイルを読み込めませんでした</p>
          <Button variant="secondary" onclick={preview}>再試行</Button>
        </div>
      {/await}
    {/if}
  </Dialog.Content>
</Dialog.Root>

{#snippet header(bytes?: Uint8Array | null, text?: string)}
  <header class="flex shrink-0 flex-wrap items-center gap-1 border-b py-2 ps-4 pe-12 md:gap-2">
    <Dialog.Title class="line-clamp-3 min-w-0 flex-1 text-sm">{file.filename}</Dialog.Title>
    {#if bytes}
      <PreviewControls {file} {bytes} {text} bind:zoom bind:code />
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="ダウンロード"
        onclick={() => saveBytes(bytes, file.filename)}
      >
        <Download aria-hidden="true" />
      </Button>
    {/if}
    <Button
      class="max-md:hidden"
      size="icon-sm"
      variant="ghost"
      aria-label={expanded ? '元のサイズに戻す' : '全画面表示'}
      onclick={() => (expanded = !expanded)}
    >
      {#if expanded}<Minimize aria-hidden="true" />{:else}<Maximize aria-hidden="true" />{/if}
    </Button>
  </header>
{/snippet}
