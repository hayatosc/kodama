<script lang="ts">
  import { MEMORY_KIND_WORDS } from '#shared/lib/memory.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { SearchInput } from '#shared/ui/search-input/index.js'
  import { MEMORY_ORIGIN_WORDS, filterMemories, formatMemoryDate } from '../model/profile.js'
  import type { MemoryView } from '@kodama/agents/protocol'

  let {
    memories,
    moreMemories = false,
    query = $bindable(''),
    searchInput = $bindable(null),
  }: {
    memories: readonly MemoryView[]
    moreMemories?: boolean
    query?: string
    searchInput?: HTMLInputElement | null
  } = $props()
  const shownMemories = $derived(filterMemories(memories, query))
</script>

{#if moreMemories}
  <p class="px-1 text-xs text-muted-foreground">
    最新の {memories.length} 件を表示しています。検索もこの範囲が対象です。
  </p>
{/if}
{#if memories.length || query}<SearchInput
    label="記憶を検索"
    bind:ref={searchInput}
    bind:value={query}
  />{/if}
{#if shownMemories.length > 0}
  <ul class="flex flex-col divide-y">
    {#each shownMemories as memory (memory.memoryId)}
      <li class="flex min-w-0 flex-col gap-1.5 px-1 py-3 wrap-anywhere">
        <span class="type-xs flex items-center gap-2 text-muted-foreground">
          <Badge class="px-1.5">{MEMORY_KIND_WORDS[memory.kind]}</Badge>
          <span>
            {MEMORY_ORIGIN_WORDS[memory.origin]} ·
            <time datetime={new Date(memory.createdAt).toISOString()}>
              {formatMemoryDate(memory.createdAt)}
            </time>
          </span>
        </span>
        <span class="text-sm">{memory.content}</span>
      </li>
    {/each}
  </ul>
{:else}
  <p class="px-2.5 py-2 text-sm text-muted-foreground" role="status">
    {memories.length === 0 ? 'まだ何も覚えていません' : '表示中の記憶に一致するものがありません'}
  </p>
{/if}
