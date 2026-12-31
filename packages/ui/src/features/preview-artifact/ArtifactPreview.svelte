<script lang="ts">
  import { artifactFormat, imageTypes, isImage } from '#entities/artifact/index.js'
  import { loadStreamdown, Prose } from '#entities/message/index.js'
  import { focusableWhileScrolling } from '#shared/lib/scroll-focus.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import { Skeleton } from '#shared/ui/skeleton/index.js'
  import { documentLimit } from './document.js'
  import { displayImage } from './image.js'
  import OfficeDocument from './OfficeDocument.svelte'
  import PreviewTable from './PreviewTable.svelte'
  import type { ArtifactMetadata, OfficePreview } from '@kodama/agents/protocol'

  let {
    file,
    bytes,
    text,
    office,
    zoom = 1,
    code = false,
    onretry,
  }: {
    file: ArtifactMetadata
    bytes: Uint8Array
    text: string | undefined
    office?: Promise<OfficePreview | null> | undefined
    zoom?: number
    code?: boolean
    onretry: () => void
  } = $props()
  const format = $derived(artifactFormat(file))
  let imageFailed = $state(false)

  function showImage(data: Uint8Array, type: string) {
    return (node: HTMLImageElement) => {
      let disposed = false
      let url: string | undefined
      void displayImage(data, type)
        .then((blob) => {
          if (disposed) return
          url = URL.createObjectURL(blob)
          node.src = url
        })
        .catch(() => {
          if (!disposed) imageFailed = true
        })
      return () => {
        disposed = true
        if (url) URL.revokeObjectURL(url)
      }
    }
  }
</script>

{#if bytes.length === 0}
  <p role="status" class="m-auto p-5">ファイルの内容がありません</p>
{:else if bytes.length > documentLimit(file)}
  <p role="status" class="m-auto p-5">プレビューの上限を超えています</p>
{:else if office}
  {#await office}
    <Skeleton class="m-6 flex-1" />
  {:then content}
    {#if content}
      <OfficeDocument {content} />
    {:else}
      <p role="status" class="m-auto p-5">このファイルの中身は表示できません</p>
    {/if}
  {:catch}
    <div class="m-auto p-5 text-center">
      <p role="alert" class="mb-3">プレビューを読み込めませんでした</p>
      <Button variant="secondary" onclick={onretry}>再試行</Button>
    </div>
  {/await}
{:else if format === undefined}
  <p role="status" class="m-auto p-5">
    この形式はプレビューできません。ダウンロードして確認してください。
  </p>
{:else if format === 'PDF'}
  {#await import('./PdfPreview.svelte')}
    <Skeleton class="m-6 flex-1" />
  {:then pdf}
    <pdf.default {bytes} {zoom} />
  {:catch}
    <p role="alert" class="m-auto p-5">PDFを表示できませんでした</p>
  {/await}
{:else if isImage(format)}
  {#if imageFailed}
    <p role="alert" class="m-auto p-5">画像を表示できませんでした</p>
  {:else}
    <div class="min-h-0 flex-1 overflow-auto bg-muted" {@attach focusableWhileScrolling}>
      <img
        class="max-w-none object-contain"
        style:width={`${zoom * 100}%`}
        style:height={`${zoom * 100}%`}
        alt={file.filename}
        {@attach showImage(bytes, imageTypes[format])}
        onerror={() => (imageFailed = true)}
      />
    </div>
  {/if}
{:else if !text}
  <p role="status" class="m-auto p-5">ファイルの内容がありません</p>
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
    <p role="alert" class="m-auto p-5">CSVを表示できませんでした</p>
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
    <p role="alert" class="m-auto p-5">プレビューを読み込めませんでした</p>
  {/await}
{:else}
  {#await loadStreamdown() then Streamdown}
    <div {@attach focusableWhileScrolling} class="min-h-0 flex-1 overflow-auto p-5 md:p-10">
      <Prose class="mx-auto max-w-3xl">
        <Streamdown content={text} streaming={false} />
      </Prose>
    </div>
  {:catch}
    <p role="alert" class="m-auto p-5">プレビューを読み込めませんでした</p>
  {/await}
{/if}
