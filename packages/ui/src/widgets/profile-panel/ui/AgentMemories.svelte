<script lang="ts">
  import Pencil from '@lucide/svelte/icons/pencil'
  import Trash2 from '@lucide/svelte/icons/trash-2'
  import { tick } from 'svelte'
  import { MEMORY_KIND_WORDS } from '#shared/lib/memory.js'
  import { cn } from '#shared/lib/utils.js'
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import { SearchInput } from '#shared/ui/search-input/index.js'
  import { Textarea } from '#shared/ui/textarea/index.js'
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

  async function revise({ memoryId, content: expected }: MemoryView): Promise<void> {
    const draft = drafts[memoryId]
    if (!draft || !onrevise || draft.saving) return
    const content = draft.content.trim()
    if (!content) return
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
      {const changed = $derived(
        draft !== undefined &&
          !draft.saving &&
          memory.content !== draft.expected &&
          memory.content !== draft.content.trim(),
      )}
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
            <form
              class="flex flex-col gap-2"
              onsubmit={(event) => {
                event.preventDefault()
                void revise(memory)
              }}
            >
              <Textarea
                id={`memory-${memory.memoryId}`}
                aria-label="記憶の内容"
                maxlength={2000}
                required
                readonly={draft.saving}
                bind:value={
                  () => drafts[memory.memoryId]?.content ?? '',
                  (content) => redraft(memory.memoryId, { content })
                }
                onkeydown={(event) => {
                  if (event.isComposing) return
                  if (event.key === 'Escape' && !draft.saving) {
                    event.preventDefault()
                    event.stopPropagation()
                    void stopEditing(memory.memoryId)
                  }
                  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                    event.preventDefault()
                    event.currentTarget.form?.requestSubmit()
                  }
                }}
              />
              <div role="status" class={cn('text-xs text-muted-foreground', !changed && 'sr-only')}>
                {#if changed}
                  <p>編集中に、この記憶が別の場所で変わりました。現在の内容：</p>
                  <p class="mt-1 whitespace-pre-wrap text-foreground">{memory.content}</p>
                {/if}
              </div>
              {#if memory.origin === 'shared'}
                <p class="text-xs text-muted-foreground">ほかのエージェントとも共有しています</p>
              {/if}
              <div class="flex justify-end gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={draft.saving}
                  onclick={() => void stopEditing(memory.memoryId)}
                >
                  キャンセル
                </Button>
                <Button size="sm" type="submit" disabled={draft.saving || !draft.content.trim()}>
                  {changed ? '上書き保存' : '保存'}
                </Button>
              </div>
            </form>
          {:else}
            <span id={`memory-${memory.memoryId}`} class="text-sm whitespace-pre-wrap">
              {memory.content}
            </span>
          {/if}
        </div>
        {#if onrevise && !draft}
          <Button
            id={`edit-${memory.memoryId}`}
            variant="ghost"
            size="icon-sm"
            class="-me-1 shrink-0 text-muted-foreground"
            aria-label="この記憶を編集"
            aria-describedby={`memory-${memory.memoryId}`}
            title="この記憶を編集"
            onclick={() => void edit(memory)}
          >
            <Pencil class="size-4" aria-hidden="true" strokeWidth={1.75} />
          </Button>
        {/if}
        {#if onforget && !draft}
          <Button
            variant="ghost"
            size="icon-sm"
            class="shrink-0 text-muted-foreground"
            aria-label="この記憶を削除"
            aria-describedby={`memory-${memory.memoryId}`}
            aria-haspopup="dialog"
            title="この記憶を削除"
            onclick={() => {
              forgetting = memory
              confirming = true
            }}
          >
            <Trash2 class="size-4" aria-hidden="true" strokeWidth={1.75} />
          </Button>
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

<AlertDialog.Root bind:open={confirming}>
  {#if forgetting}
    {const memory = $derived(forgetting)}
    <AlertDialog.Content onclose={() => (forgetting = undefined)}>
      <AlertDialog.Header>
        <AlertDialog.Title>この記憶を削除しますか？</AlertDialog.Title>
        <AlertDialog.Description>
          <span class="line-clamp-3 wrap-anywhere">「{memory.content}」</span>
          {memory.origin === 'shared'
            ? 'ほかのエージェントと共有している記憶です。削除すると、どのエージェントも使わなくなります。ほかのエージェントへの反映には、1分ほどかかることがあります。'
            : '削除すると、エージェントはこの記憶を使わなくなります。会話の履歴は残ります。'}
        </AlertDialog.Description>
      </AlertDialog.Header>
      <AlertDialog.Footer>
        <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
        <AlertDialog.Action variant="destructive" onclick={() => void forget(memory)}>
          削除
        </AlertDialog.Action>
      </AlertDialog.Footer>
    </AlertDialog.Content>
  {/if}
</AlertDialog.Root>
