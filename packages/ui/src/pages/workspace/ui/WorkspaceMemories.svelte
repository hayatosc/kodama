<script lang="ts">
  import { tick } from 'svelte'
  import { SvelteSet } from 'svelte/reactivity'
  import { ForgetMemoryDialog, MemoryActions, MemoryEditor } from '#entities/memory/index.js'
  import { answerWithin } from '#shared/api/answer-within.js'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { createRepeatable } from '#shared/api/request-ids.js'
  import { formatDay } from '#shared/lib/dates.js'
  import { watch } from '#shared/lib/effects/index.js'
  import { joinFacts } from '#shared/lib/facts.js'
  import { MEMORY_KIND_WORDS } from '#shared/lib/memory.js'
  import { toastFailure } from '#shared/lib/toast-failure.js'
  import { Button } from '#shared/ui/button/index.js'
  import { Loading } from '#shared/ui/loading/index.js'
  import { SearchInput } from '#shared/ui/search-input/index.js'
  import * as Select from '#shared/ui/select/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import { filterMemories } from '#widgets/profile-panel/index.js'
  import {
    loadWorkspaceMemories,
    mutateWorkspaceMemory,
    openWorkspaceMemorySource,
    workspaceMemories,
  } from '../api/workspace.remote.js'
  import { createMemoryListEpoch, memoryMoveTargets } from '../model/memory-panel.js'
  import type { WorkspaceMemberView, WorkspaceMemoryView } from '@kodama/agents/protocol'

  let {
    workspaceId,
    members,
    activeMembers,
    open,
    disabled = false,
  }: {
    workspaceId: string
    members: readonly WorkspaceMemberView[]
    activeMembers: readonly WorkspaceMemberView[]
    open: boolean
    disabled?: boolean
  } = $props()

  const id = $props.id()
  const listed = $derived(workspaceMemories({ workspaceId }))
  const memberById = $derived(new Map(members.map((member) => [member.agentId, member])))
  const scopes = $derived([
    ...new Set([
      `workspace:${workspaceId}`,
      ...activeMembers.map((member) => `agent:${member.agentId}`),
      ...(listed.current?.sharedScopes ?? []),
    ]),
  ])

  let more = $state<WorkspaceMemoryView[]>([])
  let next = $state<string | undefined>(undefined)
  let loadingMore = $state(false)
  let error = $state<string | undefined>(undefined)
  let query = $state('')
  let searchInput = $state<HTMLInputElement | null>(null)
  const memories = $derived([...(listed.current?.memories ?? []), ...more])
  const shown = $derived(filterMemories(memories, query))
  const epoch = createMemoryListEpoch()
  const repeatable = createRepeatable()

  let draft = $state<
    { memoryId: string; content: string; scope: string; expected: string } | undefined
  >(undefined)
  let deleting = $state<WorkspaceMemoryView | undefined>(undefined)
  let confirming = $state(false)
  let saving = $state(false)

  let source = $state<
    { memoryId: string; quote?: string; conversationName?: string; error?: string } | undefined
  >(undefined)
  let sourceRequest = 0
  const unavailableSources = new SvelteSet<string>()

  watch(
    () => open,
    (value) => {
      if (value) queueMicrotask(() => void load())
    },
  )

  async function refresh(): Promise<void> {
    epoch.invalidate()
    loadingMore = false
    await answerWithin(listed.refresh())
    more = []
    next = listed.current?.nextBefore
  }

  async function load(): Promise<void> {
    sourceRequest += 1
    source = undefined
    unavailableSources.clear()
    error = undefined
    try {
      await refresh()
    } catch (reason) {
      error = formatFailureReason(reason)
    }
  }

  async function loadMore(): Promise<void> {
    if (loadingMore || next === undefined) return
    const token = epoch.begin()
    loadingMore = true
    error = undefined
    try {
      const page = await answerWithin(loadWorkspaceMemories({ workspaceId, before: next }))
      if (!epoch.current(token)) return
      more = [...more, ...page.memories]
      next = page.nextBefore
    } catch (reason) {
      if (epoch.current(token)) error = formatFailureReason(reason)
    } finally {
      if (epoch.current(token)) loadingMore = false
    }
  }

  function scopeLabel(scope: string): string {
    if (scope.startsWith('workspace:')) return 'このワークスペース'
    if (scope === 'shared:global') return '共有'
    if (scope.startsWith('shared:')) return `共有: ${scope.slice('shared:'.length)}`
    const member = memberById.get(scope.slice('agent:'.length))
    return `メンバー: ${member?.displayName ?? '不明なメンバー'}`
  }

  function sourceLabel({ source: from }: WorkspaceMemoryView): string {
    if (!from.available) return '出典は現在利用できません'
    const name = (agentId: string) => memberById.get(agentId)?.displayName ?? '元メンバー'
    if (from.kind === 'agent') return `出典: ${name(from.id)} との個別の会話`
    const actor =
      from.actorKind === 'operator' ? 'あなた' : from.actorAgentId ? name(from.actorAgentId) : ''
    const mentions = from.mentions ?? []
    const said = joinFacts([
      actor && `${actor}の発言`,
      mentions.length > 0 && `宛先 ${mentions.map(name).join('、')}`,
    ])
    return said ? `出典: ${said}` : '出典'
  }

  function movedTo(memory: WorkspaceMemoryView, scope: string): string {
    if (scope === memory.scope) return ''
    if (scope.startsWith('workspace:')) return 'このワークスペースの全メンバーが利用できます。'
    if (scope.startsWith('shared:'))
      return `共有スペース「${scope.slice('shared:'.length)}」のメンバーが利用できます。`
    const member = memberById.get(scope.slice('agent:'.length))
    if (member === undefined) return '利用できるメンバーを確認できません。'
    return `${member.displayName} が他のワークスペースや個別の会話でも使えるようになります。`
  }

  async function toggleSource({ memoryId }: WorkspaceMemoryView): Promise<void> {
    const request = ++sourceRequest
    if (source?.memoryId === memoryId) {
      source = undefined
      return
    }
    source = { memoryId }
    try {
      const result = await answerWithin(openWorkspaceMemorySource({ workspaceId, memoryId }))
      if (sourceRequest !== request) return
      if (result.available && result.quote !== undefined) {
        source = {
          memoryId,
          quote: result.quote,
          ...(result.conversationName === undefined
            ? {}
            : { conversationName: result.conversationName }),
        }
        return
      }
      unavailableSources.add(memoryId)
      source = undefined
    } catch (reason) {
      if (sourceRequest === request) source = { memoryId, error: formatFailureReason(reason) }
    }
  }

  async function edit(memory: WorkspaceMemoryView): Promise<void> {
    draft = {
      memoryId: memory.memoryId,
      content: memory.content,
      scope: memory.scope,
      expected: memory.content,
    }
    await tick()
    document.querySelector<HTMLTextAreaElement>(`#${id}-content`)?.focus()
  }

  async function stopEditing(memoryId: string): Promise<void> {
    draft = undefined
    await tick()
    const pencil = document.querySelector<HTMLButtonElement>(`#${id}-edit-${memoryId}`)
    ;(pencil ?? searchInput)?.focus({ preventScroll: true })
  }

  async function mutate(
    memory: WorkspaceMemoryView,
    change:
      | { action: 'delete' }
      | { action: 'correct'; content: string }
      | { action: 'move'; content: string; scope: string },
  ): Promise<boolean> {
    const verb = change.action === 'delete' ? '削除' : '更新'
    saving = true
    try {
      const inputs = { memoryId: memory.memoryId, revision: memory.revision, ...change }
      const result = await repeatable(inputs, (requestId) =>
        mutateWorkspaceMemory({ workspaceId, requestId, ...inputs }),
      )
      const applied = result.status === 'applied'
      if (applied) toast(`記憶を${verb}しました`)
      else {
        toast(`記憶を${verb}できませんでした`, {
          description:
            result.reason === 'source_unavailable'
              ? '出典が現在利用できないため更新できませんでした。'
              : '別の更新と競合しました。最新の内容を確認してください。',
          variant: 'destructive',
        })
      }
      await load()
      return applied
    } catch (failure) {
      toastFailure(
        {
          refused: `記憶を${verb}できませんでした`,
          unknown: `記憶を${verb}できたか分かりません`,
        },
        failure,
      )
      return false
    } finally {
      saving = false
    }
  }

  async function save(memory: WorkspaceMemoryView, content: string): Promise<void> {
    if (draft === undefined) return
    const { scope } = draft
    const moves = scope !== memory.scope
    if (!moves && content === memory.content) return stopEditing(memory.memoryId)
    const saved = await mutate(
      memory,
      moves ? { action: 'move', content, scope } : { action: 'correct', content },
    )
    if (saved) await stopEditing(memory.memoryId)
  }

  async function forget(memory: WorkspaceMemoryView): Promise<void> {
    if (saving) return
    await mutate(memory, { action: 'delete' })
    await tick()
    if (document.activeElement === document.body) searchInput?.focus({ preventScroll: true })
  }
</script>

<div class="flex min-h-0 flex-col gap-3">
  {#if memories.length > 0}
    <SearchInput label="記憶を検索" bind:ref={searchInput} bind:value={query} />
  {/if}
  {#if error !== undefined}
    <div class="flex items-center justify-between gap-2 rounded-lg border p-3 text-xs">
      <span>記憶を読み込めませんでした: {error}</span>
      <Button size="sm" variant="ghost" onclick={() => void load()}>再試行</Button>
    </div>
  {/if}
  <div class="max-h-[60dvh] min-h-0 overflow-y-auto overscroll-contain">
    {#if shown.length > 0}
      <ul class="flex flex-col divide-y">
        {#each shown as memory (memory.memoryId)}
          <li class="flex min-w-0 items-start gap-2 px-1 py-3">
            <div class="flex min-w-0 flex-1 flex-col gap-1.5 wrap-anywhere">
              <div
                class="type-xs flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground"
              >
                <span class="font-semibold">{MEMORY_KIND_WORDS[memory.kind]}</span>
                <span>{scopeLabel(memory.scope)}</span>
                <time datetime={new Date(memory.createdAt).toISOString()}>
                  {formatDay(memory.createdAt)}
                </time>
              </div>
              {#if draft?.memoryId === memory.memoryId}
                <MemoryEditor
                  id={`${id}-content`}
                  bind:content={draft.content}
                  expected={draft.expected}
                  current={memory.content}
                  {saving}
                  {disabled}
                  onsave={(content) => void save(memory, content)}
                  oncancel={() => void stopEditing(memory.memoryId)}
                >
                  <Select.Root
                    class="w-full"
                    aria-label="移動先"
                    disabled={saving}
                    bind:value={draft.scope}
                  >
                    {#each memoryMoveTargets(memory, scopes) as scope (scope)}
                      <Select.Item value={scope}>{scopeLabel(scope)}</Select.Item>
                    {/each}
                  </Select.Root>
                  {#if movedTo(memory, draft.scope) !== ''}
                    <p class="text-xs text-muted-foreground">
                      移動後: {movedTo(memory, draft.scope)}
                    </p>
                  {/if}
                </MemoryEditor>
              {:else}
                <span id={`${id}-memory-${memory.memoryId}`} class="text-sm whitespace-pre-wrap">
                  {memory.content}
                </span>
                <div class="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                  <span>{sourceLabel(memory)}</span>
                  {#if
                    memory.source.entries !== undefined &&
                    memory.source.available &&
                    !unavailableSources.has(memory.memoryId)
                  }
                    <Button
                      variant="ghost"
                      size="sm"
                      class="px-1.5 text-xs"
                      aria-expanded={source?.memoryId === memory.memoryId}
                      onclick={() => void toggleSource(memory)}
                    >
                      {source?.memoryId === memory.memoryId ? '出典を閉じる' : '出典を開く'}
                    </Button>
                  {/if}
                </div>
                {#if source?.memoryId === memory.memoryId}
                  <div role="status" class="flex flex-col gap-1 text-xs text-muted-foreground">
                    {#if source.error !== undefined}
                      <p>{source.error}</p>
                    {:else if source.quote === undefined}
                      <p>出典を確認中…</p>
                    {:else}
                      {#if source.conversationName !== undefined}
                        <p>{source.conversationName}</p>
                      {/if}
                      <p class="rounded-md bg-muted p-2 text-foreground">「{source.quote}」</p>
                    {/if}
                  </div>
                {/if}
              {/if}
            </div>
            {#if draft?.memoryId !== memory.memoryId}
              <MemoryActions
                editId={`${id}-edit-${memory.memoryId}`}
                describedby={`${id}-memory-${memory.memoryId}`}
                disabled={saving || disabled}
                onedit={() => void edit(memory)}
                onforget={() => {
                  deleting = memory
                  confirming = true
                }}
              />
            {/if}
          </li>
        {/each}
      </ul>
    {:else if listed.current !== undefined}
      <p role="status" class="py-2 text-sm text-muted-foreground">
        {memories.length === 0
          ? 'まだ何も覚えていません'
          : '表示中の記憶に一致するものがありません'}
      </p>
    {:else if error === undefined}
      <Loading label="記憶を読み込んでいます…" onretry={load} />
    {/if}
    {#if next !== undefined}
      <div class="flex flex-col items-center gap-2 py-2">
        <p class="text-xs text-muted-foreground">
          最新の {memories.length} 件を表示しています。検索もこの範囲が対象です。
        </p>
        <Button
          variant="secondary"
          size="sm"
          disabled={saving || loadingMore}
          onclick={() => void loadMore()}
        >
          {loadingMore ? '読み込み中…' : 'さらに読み込む'}
        </Button>
      </div>
    {/if}
  </div>
</div>

<ForgetMemoryDialog
  bind:memory={deleting}
  bind:open={confirming}
  consequence={({ scope }) =>
    `${
      scope.startsWith('agent:')
        ? '削除すると、このメンバーは個別の会話でもこの記憶を使わなくなります。'
        : scope.startsWith('shared:')
          ? '共有している記憶です。削除すると、どのエージェントも使わなくなります。'
          : '削除すると、このワークスペースのメンバーはこの記憶を使わなくなります。'
    }会話の履歴は残ります。`
  }
  onforget={(memory) => void forget(memory)}
/>
