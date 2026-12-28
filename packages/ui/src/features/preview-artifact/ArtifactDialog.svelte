<script lang="ts">
  import Copy from '@lucide/svelte/icons/copy'
  import Download from '@lucide/svelte/icons/download'
  import Maximize from '@lucide/svelte/icons/maximize'
  import Minimize from '@lucide/svelte/icons/minimize'
  import {
    ArtifactCard,
    artifactFormat,
    previewLimit,
    imageTypes,
    isImage,
  } from '#entities/artifact/index.js'
  import { loadStreamdown, Prose } from '#entities/message/index.js'
  import { useTimeout } from '#shared/lib/effects/index.js'
  import { focusableWhileScrolling } from '#shared/lib/scroll-focus.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import { Skeleton } from '#shared/ui/skeleton/index.js'
  import { displayImage, svgAsPng } from './image.js'
  import OfficeDocument from './OfficeDocument.svelte'
  import PreviewTable from './PreviewTable.svelte'
  import { decodeText } from './text.js'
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
  let feedback = $state('')
  let error = $state('')
  let unavailable = $state(false)
  let request = $state.raw<Promise<Uint8Array | null>>()
  let officeRequest = $state.raw<ReturnType<PreviewOffice>>()
  const format = $derived(artifactFormat(file))
  const office = $derived(
    previewOffice !== undefined && /\.(?:docx|xlsx|pptx)$/i.test(file.filename),
  )
  const previewable = $derived(format !== undefined || office)
  const limit = $derived(office ? previewLimit('PDF') : previewLimit(format))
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

  function showImage(bytes: Uint8Array, type: string) {
    return (node: HTMLImageElement) => {
      let disposed = false
      let url: string | undefined
      void displayImage(bytes, type)
        .then((blob) => {
          if (disposed) return
          url = URL.createObjectURL(blob)
          node.src = url
        })
        .catch(() => {
          if (!disposed) error = '画像を表示できませんでした'
        })
      return () => {
        disposed = true
        if (url) URL.revokeObjectURL(url)
      }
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
        ? 'ファイルを利用できません'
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
    feedback = ''
    error = ''
    zoom = 1
    request = imageRequest ?? read()
    if (office) {
      officeRequest = previewOffice?.({ agentId, artifactId: file.artifactId })
      officeRequest?.catch(() => undefined)
    }
    open = true
  }

  function save(bytes: Uint8Array, filename = file.filename) {
    const url = URL.createObjectURL(
      new Blob([new Uint8Array(bytes)], { type: 'application/octet-stream' }),
    )
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  async function download() {
    downloading = true
    error = ''
    try {
      const bytes = await (imageRequest ?? read())
      if (bytes) save(bytes)
    } catch {
      error = 'ダウンロードできませんでした'
    } finally {
      downloading = false
    }
  }

  async function saveAsPng(bytes: Uint8Array) {
    error = ''
    try {
      save(await svgAsPng(bytes), `${file.filename.replace(/\.svg$/i, '')}.png`)
    } catch {
      error = 'PNGに変換できませんでした'
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      feedback = 'コピーしました'
    } catch {
      feedback = 'コピーできませんでした'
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
        {const text = $derived(
          bytes && bytes.length <= limit && !isImage(format) && format !== 'PDF' && !office
            ? decodeText(bytes)
            : undefined,
        )}
        {@render header(bytes, text)}
        {#if !bytes}
          <p role="status" class="m-auto">{notice}</p>
        {:else if bytes.length > limit || bytes.length === 0}
          <p role="status" class="m-auto">
            {bytes.length === 0 ? 'ファイルの内容がありません' : 'プレビューの上限を超えています'}
          </p>
        {:else if office}
          {#await officeRequest}
            <Skeleton class="m-6 flex-1" />
          {:then content}
            {#if content}
              <OfficeDocument {content} />
            {:else}
              <p role="status" class="m-auto">このファイルの中身は表示できません</p>
            {/if}
          {:catch}
            <div class="m-auto text-center">
              <p role="alert" class="mb-3">プレビューを読み込めませんでした</p>
              <Button variant="secondary" onclick={preview}>再試行</Button>
            </div>
          {/await}
        {:else if format === 'PDF'}
          {#await import('./PdfPreview.svelte')}
            <Skeleton class="m-6 flex-1" />
          {:then pdf}
            <pdf.default {bytes} {zoom} />
          {:catch}
            <p role="alert" class="m-auto">PDFを表示できませんでした</p>
          {/await}
        {:else if isImage(format)}
          {const imageType = $derived(imageTypes[format])}
          <div class="min-h-0 flex-1 overflow-auto bg-muted" {@attach focusableWhileScrolling}>
            <img
              class="max-w-none object-contain"
              style:width={`${zoom * 100}%`}
              style:height={`${zoom * 100}%`}
              alt={file.filename}
              {@attach showImage(bytes, imageType)}
              onerror={() => (error = '画像を表示できませんでした')}
            />
          </div>
          {#if error}<p role="alert" class="p-3 text-center">{error}</p>{/if}
        {:else if !text}
          <p role="status" class="m-auto">ファイルの内容がありません</p>
        {:else if code || format === 'テキスト'}
          <pre
            {@attach focusableWhileScrolling}
            class={cn(
              'mono-sm m-0 flex-1 overflow-auto p-5',
              format === 'テキスト' && 'wrap-anywhere whitespace-pre-wrap',
            )}
          ><code
              >{text}</code
            ></pre>
        {:else if format === 'CSV'}
          {#await import('./csv.js').then(({ parseCsv }) => parseCsv(text)) then data}
            <div {@attach focusableWhileScrolling} class="min-h-0 flex-1 overflow-auto">
              {#if data.truncated}
                <p class="p-3 text-sm">先頭の{data.rows.length}行・最大50列を表示しています</p>
              {/if}
              <PreviewTable rows={data.rows} label={file.filename} />
            </div>
          {:catch}
            <p role="alert" class="m-auto">CSVを表示できませんでした</p>
          {/await}
        {:else if format === 'HTML'}
          {#await import('./preview.js') then renderer}
            <iframe
              class="w-full flex-1 bg-white"
              title={file.filename}
              sandbox=""
              referrerpolicy="no-referrer"
              srcdoc={renderer.previewDocument(text)}
            ></iframe>
          {:catch}
            <p role="alert" class="m-auto">プレビューを読み込めませんでした</p>
          {/await}
        {:else}
          {#await loadStreamdown() then Streamdown}
            <div {@attach focusableWhileScrolling} class="flex-1 overflow-auto p-5 md:p-10">
              <Prose class="mx-auto max-w-3xl">
                <Streamdown content={text} streaming={false} />
              </Prose>
            </div>
          {:catch}
            <p role="alert" class="m-auto">プレビューを読み込めませんでした</p>
          {/await}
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
    {#if bytes && (format === 'PDF' || isImage(format))}
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="縮小"
        disabled={zoom <= 0.5}
        onclick={() => (zoom -= 0.25)}
      >
        −
      </Button>
      <Button
        variant="ghost"
        size="sm"
        aria-label={`${zoom * 100}%、表示倍率をリセット`}
        onclick={() => (zoom = 1)}
      >
        {zoom * 100}%
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="拡大"
        disabled={zoom >= 3}
        onclick={() => (zoom += 0.25)}
      >
        ＋
      </Button>
    {/if}
    {#if text}
      {#if format !== 'テキスト'}
        <div class="order-last flex rounded-lg bg-muted p-0.5 max-md:w-full md:order-0">
          {#each [false, true] as source (source)}
            <Button
              size="sm"
              class="flex-auto"
              variant={code === source ? 'secondary' : 'ghost'}
              aria-pressed={code === source}
              onclick={() => (code = source)}
            >
              {source ? 'コード' : 'プレビュー'}
            </Button>
          {/each}
        </div>
      {/if}
      <span role="status" class="text-xs text-muted-foreground">{feedback}</span>
      <Button size="icon-sm" variant="ghost" aria-label="コピー" onclick={() => copy(text)}>
        <Copy aria-hidden="true" />
      </Button>
    {/if}
    {#if bytes && format === 'SVG'}
      <Button
        size="sm"
        variant="secondary"
        class="order-last max-md:w-full md:order-0"
        onclick={() => saveAsPng(bytes)}
      >
        PNGで保存
      </Button>
    {/if}
    {#if bytes}
      <Button size="icon-sm" variant="ghost" aria-label="ダウンロード" onclick={() => save(bytes)}>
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
