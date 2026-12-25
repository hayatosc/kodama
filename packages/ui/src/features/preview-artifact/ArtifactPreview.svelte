<script lang="ts">
  import { artifactFormat, previewLimit, imageTypes, isImage } from '#entities/artifact/index.js'
  import { loadStreamdown, Prose } from '#entities/message/index.js'
  import { focusableWhileScrolling } from '#shared/lib/scroll-focus.js'
  import { Skeleton } from '#shared/ui/skeleton/index.js'
  import { displayImage } from './image.js'
  import type { ArtifactMetadata } from '@kodama/agents/protocol'

  let {
    file,
    bytes,
    loading = false,
    error,
    compact = false,
  }: {
    file: ArtifactMetadata
    bytes: Uint8Array | null | undefined
    loading?: boolean
    error?: string | undefined
    compact?: boolean
  } = $props()
  const format = $derived(artifactFormat(file))
  const limit = $derived(previewLimit(format))
  const oversized = $derived(file.size > limit)
  let imageError = $state(false)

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
        .catch(() => (imageError = true))
      return () => {
        disposed = true
        if (url) URL.revokeObjectURL(url)
      }
    }
  }
</script>

{#if loading}
  <Skeleton class={compact ? 'h-32 w-full' : 'm-6 flex-1'} />
{:else if error}
  <p role="alert" class="text-xs text-destructive">{error}</p>
{:else if oversized}
  <p role="status" class="text-xs text-muted-foreground">
    プレビューの上限を超えています。ダウンロードして確認してください。
  </p>
{:else if bytes === null || bytes === undefined}
  <p role="status" class="text-xs text-muted-foreground">プレビューを表示できません</p>
{:else if imageError}
  <p role="alert" class="text-xs text-destructive">画像を表示できませんでした</p>
{:else if bytes.byteLength === 0}
  <p role="status" class="text-xs text-muted-foreground">ファイルの内容がありません</p>
{:else if format === 'PDF'}
  {#await import('./PdfPreview.svelte')}
    <Skeleton class={compact ? 'h-32 w-full' : 'm-6 flex-1'} />
  {:then pdf}
    <div class={compact ? 'max-h-80 overflow-auto' : 'min-h-0 flex-1 overflow-auto'}>
      <pdf.default {bytes} zoom={1} />
    </div>
  {:catch}
    <p role="alert" class="text-xs text-destructive">PDFを表示できませんでした</p>
  {/await}
{:else if format && isImage(format)}
  <div
    class={
      compact
        ? 'max-h-80 overflow-auto rounded-md bg-muted'
        : 'min-h-0 flex-1 overflow-auto bg-muted'
    }
    {@attach focusableWhileScrolling}
  >
    <img
      class="max-w-full object-contain"
      alt={file.filename}
      {@attach showImage(bytes, imageTypes[format])}
      onerror={() => (imageError = true)}
    />
  </div>
{:else if format === 'CSV'}
  {#await
    import('./csv.js').then(({ parseCsv }) => parseCsv(new TextDecoder().decode(bytes))) then data
  }
    <div class={compact ? 'max-h-80 overflow-auto' : 'min-h-0 flex-1 overflow-auto'}>
      {#if data.truncated}
        <p class="p-3 text-sm">先頭の{data.rows.length}行・最大50列を表示しています</p>
      {/if}
      <table
        class="w-full border-collapse text-start text-sm tabular-nums"
        aria-label={file.filename}
      >
        <tbody>
          {#each data.rows as row, i (i)}
            <tr class="even:bg-muted/40">
              {#each row as cell, j (j)}
                <td class="max-w-96 min-w-24 border px-3 py-2 wrap-anywhere whitespace-pre-wrap">
                  {cell}
                </td>
              {/each}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {:catch}
    <p role="alert" class="text-xs text-destructive">CSVを表示できませんでした</p>
  {/await}
{:else if format === 'HTML'}
  {#await
    import('./preview.js').then((renderer) =>
      renderer.previewDocument(new TextDecoder().decode(bytes)),
    ) then html
  }
    <iframe
      class={compact ? 'h-64 w-full rounded-md border bg-white' : 'w-full flex-1 bg-white'}
      title={file.filename}
      sandbox=""
      referrerpolicy="no-referrer"
      srcdoc={html}
    ></iframe>
  {:catch}
    <p role="alert" class="text-xs text-destructive">プレビューを読み込めませんでした</p>
  {/await}
{:else if format}
  {#await loadStreamdown() then Streamdown}
    <div
      class={
        compact
          ? 'max-h-80 overflow-auto rounded-md bg-muted/40 p-3'
          : 'flex-1 overflow-auto p-5 md:p-10'
      }
      {@attach focusableWhileScrolling}
    >
      <Prose><Streamdown content={new TextDecoder().decode(bytes)} streaming={false} /></Prose>
    </div>
  {:catch}
    <pre class="max-h-80 overflow-auto text-xs wrap-break-word whitespace-pre-wrap">{
      new TextDecoder().decode(bytes)
    }</pre>
  {/await}
{:else}
  <p role="status" class="text-xs text-muted-foreground">
    この形式はプレビューできません。ダウンロードして確認してください。
  </p>
{/if}
