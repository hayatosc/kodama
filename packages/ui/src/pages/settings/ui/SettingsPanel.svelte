<script lang="ts" generics="T">
  import { SlowLoad } from '#shared/ui/loading/index.js'
  import { Skeleton } from '#shared/ui/skeleton/index.js'
  import ReadFailed from './ReadFailed.svelte'
  import type { Snippet } from 'svelte'

  let {
    load,
    children,
  }: {
    load: () => Promise<{ default: T }>
    children: Snippet<[T]>
  } = $props()

  let attempt = $state(0)
</script>

{#key attempt}
  {#await load()}
    <div role="status" class="flex flex-col gap-3">
      <span class="sr-only">読み込み中…</span>
      <SlowLoad onretry={() => location.reload()}>
        <Skeleton class="h-9 w-full" />
        <Skeleton class="h-20 w-full" />
        <Skeleton class="h-20 w-full" />
      </SlowLoad>
    </div>
  {:then view}
    {@render children(view.default)}
  {:catch error}
    <ReadFailed
      title="設定画面を読み込めませんでした"
      {error}
      action={attempt ? 'ページを読み直す' : undefined}
      onretry={() => (attempt ? location.reload() : attempt++)}
    />
  {/await}
{/key}
