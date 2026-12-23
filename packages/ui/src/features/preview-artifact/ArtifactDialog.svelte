<script lang="ts">
  import Copy from '@lucide/svelte/icons/copy'
  import Download from '@lucide/svelte/icons/download'
  import Maximize from '@lucide/svelte/icons/maximize'
  import Minimize from '@lucide/svelte/icons/minimize'
  import { ArtifactCard, artifactFormat, previewLimit } from '#entities/artifact/index.js'
  import { loadStreamdown, Prose } from '#entities/message/index.js'
  import { useTimeout } from '#shared/lib/effects/index.js'
  import { focusableWhileScrolling } from '#shared/lib/scroll-focus.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import { Skeleton } from '#shared/ui/skeleton/index.js'
  import type { LoadArtifact } from './index.js'
  import type { ArtifactMetadata } from '@kodama/agents/protocol'

  let { file, agentId, load }: { file: ArtifactMetadata; agentId: string; load: LoadArtifact } =
    $props()
  let open = $state(false)
  let expanded = $state(false)
  let code = $state(false)
  let downloading = $state(false)
  let feedback = $state('')
  let error = $state('')
  let unavailable = $state(false)
  let request = $state.raw<Promise<Uint8Array | null>>()
  const format = $derived(artifactFormat(file))
  const oversized = $derived(file.size > previewLimit)
  let checkedAt = $state(Date.now())
  const expired = $derived(file.expiresAt <= checkedAt)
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
        : error || (oversized && format ? 'プレビューの上限を超えています' : ''),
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
    request = read()
    open = true
  }

  function save(bytes: Uint8Array) {
    const url = URL.createObjectURL(
      new Blob([new Uint8Array(bytes)], { type: 'application/octet-stream' }),
    )
    const link = document.createElement('a')
    link.href = url
    link.download = file.filename
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  async function download() {
    downloading = true
    error = ''
    try {
      const bytes = await read()
      if (bytes) save(bytes)
    } catch {
      error = 'ダウンロードできませんでした'
    } finally {
      downloading = false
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

<ArtifactCard
  {file}
  {format}
  {notice}
  {downloading}
  onpreview={format && !expired && !unavailable && !oversized ? preview : undefined}
  ondownload={expired || unavailable ? undefined : download}
/>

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
        {@const text =
          bytes && bytes.length <= previewLimit ? new TextDecoder().decode(bytes) : undefined}
        {@render header(bytes, text)}
        {#if !bytes}
          <p role="status" class="m-auto">{notice}</p>
        {:else if !text}
          <p role="status" class="m-auto">
            {text === '' ? 'ファイルの内容がありません' : 'プレビューの上限を超えています'}
          </p>
        {:else if code}
          <pre {@attach focusableWhileScrolling} class="mono-sm m-0 flex-1 overflow-auto p-5"><code
              >{text}</code
            ></pre>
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
    <Dialog.Title class="min-w-0 flex-1 truncate text-sm">{file.filename}</Dialog.Title>
    {#if text}
      <div class="order-last flex rounded-lg bg-muted p-0.5 max-md:w-full md:order-0">
        {#each [false, true] as source (source)}
          <Button
            size="sm"
            class="flex-1"
            variant={code === source ? 'secondary' : 'ghost'}
            aria-pressed={code === source}
            onclick={() => (code = source)}
          >
            {source ? 'コード' : 'プレビュー'}
          </Button>
        {/each}
      </div>
      <span role="status" class="text-xs text-muted-foreground">{feedback}</span>
      <Button size="icon-sm" variant="ghost" aria-label="コピー" onclick={() => copy(text)}>
        <Copy aria-hidden="true" />
      </Button>
    {/if}
    {#if bytes}<Button
        size="icon-sm"
        variant="ghost"
        aria-label="ダウンロード"
        onclick={() => save(bytes)}
      >
        <Download aria-hidden="true" />
      </Button>{/if}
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
