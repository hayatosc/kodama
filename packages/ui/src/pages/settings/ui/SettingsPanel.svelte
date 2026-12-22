<script lang="ts" generics="T">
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
    <p role="status" class="text-sm text-muted-foreground">読み込み中…</p>
  {:then view}
    {@render children(view.default)}
  {:catch error}
    <ReadFailed title="設定画面を読み込めませんでした" {error} onretry={() => attempt++} />
  {/await}
{/key}
