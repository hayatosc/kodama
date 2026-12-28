<script lang="ts">
  import { tick } from 'svelte'
  import { ForgetMemoryDialog, MemoryActions, MemoryEditor } from '#entities/memory/index.js'
  import { MEMORY_KIND_WORDS } from '#shared/lib/memory.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import { SearchInput } from '#shared/ui/search-input/index.js'
  import {
    MEMORY_ORIGIN_WORDS,
    filterMemories,
    formatMemoryDate,
    type MemoryDrafts,
    type MemoryRevision,
  } from '../model/profile.js'
  import type { MemoryView } from '@kodama/agents/protocol'

  let {
    memories,
    moreMemories = false,
    onmore,
    onrevise,
    onforget,
    query = $bindable(''),
    drafts = $bindable({}),
    searchInput = $bindable(null),
  }: {
    memories: readonly MemoryView[]
    moreMemories?: boolean
    onmore?: (() => void) | undefined
    onrevise?: ((revision: MemoryRevision) => Promise<boolean>) | undefined
    onforget?: ((memoryId: string) => Promise<void>) | undefined
    query?: string
    drafts?: MemoryDrafts
    searchInput?: HTMLInputElement | null
  } = $props()
  const shownMemories = $derived(filterMemories(memories, query))

  let forgetting = $state<MemoryView>()
  let confirming = $state(false)
  let busy = $state(false)

  function redraft(memoryId: string, change: Partial<MemoryDrafts[string]>): void {
    const draft = drafts[memoryId]
    if (draft) drafts = { ...drafts, [memoryId]: { ...draft, ...change } }
  }

  async function edit(memory: MemoryView): Promise<void> {
    drafts = {
      ...drafts,
      [memory.memoryId]: { content: memory.content, expected: memory.content, saving: false },
    }
    await tick()
    document.querySelector<HTMLTextAreaElement>(`#memory-${memory.memoryId}`)?.focus()
  }

  async function stopEditing(memoryId: string): Promise<void> {
    const { [memoryId]: _, ...rest } = drafts
    drafts = rest
    await tick()
    const pencil = document.querySelector<HTMLButtonElement>(`#edit-${memoryId}`)
    ;(pencil ?? searchInput)?.focus({ preventScroll: true })
  }

  async function revise(
    { memoryId, content: expected }: MemoryView,
    content: string,
  ): Promise<void> {
    if (!onrevise) return
    if (content === expected) return stopEditing(memoryId)
    redraft(memoryId, { saving: true })
    try {
      if (await onrevise({ memoryId, content, expected })) await stopEditing(memoryId)
    } finally {
      redraft(memoryId, { saving: false })
    }
  }

  async function forget(memory: MemoryView): Promise<void> {
    if (!onforget || busy) return
    busy = true
    try {
      await onforget(memory.memoryId)
    } finally {
      busy = false
      await tick()
      if (document.activeElement === document.body) searchInput?.focus({ preventScroll: true })
    }
  }
</script>

{#if memories.length || query}
  <SearchInput label="記憶を検索" bind:ref={searchInput} bind:value={query} />
{/if}
{#if shownMemories.length > 0}
  <ul class="flex flex-col divide-y">
    {#each shownMemories as memory (memory.memoryId)}
      {const draft = $derived(drafts[memory.memoryId])}
      <li class="flex min-w-0 items-start gap-2 px-1 py-3">
        <div class="flex min-w-0 flex-1 flex-col gap-1.5 wrap-anywhere">
          <span class="type-xs flex items-center gap-2 text-muted-foreground">
            <Badge class="px-1.5">{MEMORY_KIND_WORDS[memory.kind]}</Badge>
            <span>
              {MEMORY_ORIGIN_WORDS[memory.origin]} ·
              <time datetime={new Date(memory.createdAt).toISOString()}>
                {formatMemoryDate(memory.createdAt)}
              </time>
            </span>
          </span>
          {#if draft}
            <MemoryEditor
              id={`memory-${memory.memoryId}`}
              bind:content={
                () => drafts[memory.memoryId]?.content ?? '',
                (content) => redraft(memory.memoryId, { content })
              }
              expected={draft.expected}
              current={memory.content}
              saving={draft.saving}
              onsave={(content) => void revise(memory, content)}
              oncancel={() => void stopEditing(memory.memoryId)}
            >
              {#if memory.origin === 'shared'}
                <p class="text-xs text-muted-foreground">ほかのエージェントとも共有しています</p>
              {/if}
            </MemoryEditor>
          {:else}
            <span id={`memory-${memory.memoryId}`} class="text-sm whitespace-pre-wrap">
              {memory.content}
            </span>
          {/if}
        </div>
        {#if !draft}
          <MemoryActions
            editId={`edit-${memory.memoryId}`}
            describedby={`memory-${memory.memoryId}`}
            onedit={onrevise && (() => void edit(memory))}
            onforget={
              onforget &&
              (() => {
                forgetting = memory
                confirming = true
              })
            }
          />
        {/if}
      </li>
    {/each}
  </ul>
{:else}
  <p class="px-2.5 py-2 text-sm text-muted-foreground" role="status">
    {memories.length === 0 ? 'まだ何も覚えていません' : '表示中の記憶に一致するものがありません'}
  </p>
{/if}
{#if moreMemories}
  <div class="flex flex-col items-center gap-2 py-2">
    <p class="px-1 text-xs text-muted-foreground">
      最新の {memories.length} 件を表示しています。検索もこの範囲が対象です。
    </p>
    {#if onmore}
      <Button variant="secondary" size="sm" onclick={onmore}>さらに読み込む</Button>
    {/if}
  </div>
{/if}

<ForgetMemoryDialog
  bind:memory={forgetting}
  bind:open={confirming}
  consequence={({ origin }) =>
    origin === 'shared'
      ? 'ほかのエージェントと共有している記憶です。削除すると、どのエージェントも使わなくなります。ほかのエージェントへの反映には、1分ほどかかることがあります。'
      : '削除すると、エージェントはこの記憶を使わなくなります。会話の履歴は残ります。'
  }
  onforget={(memory) => void forget(memory)}
/>
