<script lang="ts" generics="T">
  import { Loading } from '#shared/ui/loading/index.js'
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
    <Loading label="読み込み中…" onretry={() => location.reload()} />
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
