<script lang="ts">
  import Copy from '@lucide/svelte/icons/copy'
  import { artifactFormat, isImage } from '#entities/artifact/index.js'
  import { saveBytes } from '#shared/lib/save-file.js'
  import { Button } from '#shared/ui/button/index.js'
  import { svgAsPng } from './image.js'
  import type { ArtifactMetadata } from '@kodama/agents/protocol'

  let {
    file,
    bytes,
    text,
    zoom = $bindable(1),
    code = $bindable(false),
  }: {
    file: ArtifactMetadata
    bytes: Uint8Array
    text: string | undefined
    zoom: number
    code: boolean
  } = $props()
  const format = $derived(artifactFormat(file))
  let feedback = $state('')

  async function copy(content: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(content)
      feedback = 'コピーしました'
    } catch {
      feedback = 'コピーできませんでした'
    }
  }

  async function saveAsPng(): Promise<void> {
    feedback = ''
    try {
      saveBytes(await svgAsPng(bytes), `${file.filename.replace(/\.svg$/i, '')}.png`)
    } catch {
      feedback = 'PNGに変換できませんでした'
    }
  }
</script>

{#if format === 'PDF' || isImage(format)}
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
{#if text && format !== 'テキスト'}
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
{#if text}
  <Button size="icon-sm" variant="ghost" aria-label="コピー" onclick={() => void copy(text)}>
    <Copy aria-hidden="true" />
  </Button>
{/if}
{#if format === 'SVG'}
  <Button
    size="sm"
    variant="secondary"
    class="order-last max-md:w-full md:order-0"
    onclick={() => void saveAsPng()}
  >
    PNGで保存
  </Button>
{/if}
