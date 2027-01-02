<script lang="ts">
  import Trash2 from '@lucide/svelte/icons/trash-2'
  import { memberActive } from '#entities/workspace/index.js'
  import { watch } from '#shared/lib/effects/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import * as Select from '#shared/ui/select/index.js'
  import { Textarea } from '#shared/ui/textarea/index.js'
  import { workspaceMemories } from '#widgets/app-shell/index.js'
  import {
    MEMORY_CONTENT_LIMIT,
    WorkspaceMemoryDialogModel,
  } from '../model/memory-dialog.svelte.js'
  import { memoryMoveTargets } from '../model/memory-panel.js'
  import type {
    AgentSummary,
    WorkspaceMemberView,
    WorkspaceMemoryView,
  } from '@kodama/agents/protocol'

  let {
    workspaceId,
    agents,
    members,
    archived,
    open = $bindable(false),
  }: {
    workspaceId: string
    agents: readonly AgentSummary[]
    members: readonly WorkspaceMemberView[]
    archived: boolean
    open?: boolean
  } = $props()

  const activeMembers = $derived(
    members.filter((member) => memberActive(member.agentId, agents, members)),
  )
  const memberMap = $derived(new Map(members.map((member) => [member.agentId, member])))

  const memoriesQuery = $derived(workspaceMemories({ workspaceId }))
  const memoryList = $derived(memoriesQuery.current?.memories ?? [])
  const memoryScopeOptions = $derived([
    ...new Map(
      [
        `workspace:${workspaceId}`,
        ...activeMembers.map((member) => `agent:${member.agentId}`),
        ...(memoriesQuery.current?.sharedScopes ?? []),
      ].map((scope) => [scope, scope]),
    ).keys(),
  ])
  const panel = new WorkspaceMemoryDialogModel(
    () => workspaceId,
    () => memoriesQuery,
  )
  const memoryDisplay = $derived([...memoryList, ...panel.more])

  watch(
    () => open,
    (open) => {
      if (open) queueMicrotask(() => void panel.initialize())
      else queueMicrotask(() => panel.reset())
    },
  )

  watch(
    () => archived,
    (value) => {
      if (value) queueMicrotask(() => (open = false))
    },
  )

  function memoryScopeLabel(scope: string): string {
    if (scope.startsWith('workspace:')) return 'このワークスペース'
    if (scope.startsWith('shared:')) return `共有: ${scope.slice('shared:'.length)}`
    const member = memberMap.get(scope.slice('agent:'.length))
    return `メンバー: ${member?.displayName ?? '不明なメンバー'}`
  }

  function memoryKindLabel(kind: WorkspaceMemoryView['kind']): string {
    if (kind === 'instruction') return '方針'
    if (kind === 'fact') return '事実'
    if (kind === 'event') return '出来事'
    return 'タスク'
  }

  function memorySourceLabel(memory: WorkspaceMemoryView): string {
    if (!memory.source.available) return '出典は現在利用できません'
    if (memory.source.kind === 'agent') {
      const owner = memberMap.get(memory.source.id)?.displayName ?? '元メンバー'
      return `出典・${owner} とのDM`
    }
    const actor =
      memory.source.actorKind === 'operator'
        ? 'オペレーター'
        : memory.source.actorAgentId === undefined || memory.source.actorAgentId === null
          ? ''
          : (memberMap.get(memory.source.actorAgentId)?.displayName ?? 'メンバー')
    const via = actor.length > 0 ? `・${actor}の発言` : ''
    const mentions =
      memory.source.mentions && memory.source.mentions.length > 0
        ? `・宛先 ${memory.source.mentions.map((id) => memberMap.get(id)?.displayName ?? '元メンバー').join(', ')}`
        : ''
    return `出典${via}${mentions}`
  }

  function moveTargetPreview(memory: WorkspaceMemoryView): string {
    if (panel.editMemoryScope === memory.scope) return ''
    if (panel.editMemoryScope.startsWith('workspace:'))
      return 'このワークスペースの全メンバーが利用できます。'
    if (panel.editMemoryScope.startsWith('shared:'))
      return `共有スペース「${panel.editMemoryScope.slice('shared:'.length)}」のメンバーが利用できます。`
    const member = memberMap.get(panel.editMemoryScope.slice('agent:'.length))
    if (member === undefined) return '利用できるメンバーを確認できません。'
    return `${member.displayName} が他のワークスペースやDMでも使えるようになります。`
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content>
    <Dialog.Header>
      <Dialog.Title>ワークスペースのメモリ</Dialog.Title>
    </Dialog.Header>
    <div
      class="flex max-h-[60dvh] min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain wrap-anywhere"
    >
      {#if panel.error !== undefined}
        <div class="flex items-center justify-between gap-2 rounded-lg border p-3 text-xs">
          <span>メモリを読み込めませんでした: {panel.error}</span>
          <Button size="sm" variant="ghost" onclick={() => void panel.initialize()}>再試行</Button>
        </div>
      {/if}
      {#if memoriesQuery.current === undefined && panel.error === undefined}
        <p class="text-sm text-muted-foreground">メモリを読み込み中…</p>
      {/if}
      {#each memoryDisplay as memory (memory.memoryId)}
        <div class="flex flex-col gap-2 rounded-lg border p-3">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-semibold">{memoryScopeLabel(memory.scope)}</span>
            <span class="text-xs text-muted-foreground">{memoryKindLabel(memory.kind)}</span>
          </div>
          {#if panel.editingMemory === memory.memoryId}
            <Textarea
              aria-label="メモリの内容"
              aria-invalid={panel.memoryTooLong}
              aria-describedby={panel.memoryTooLong ? 'memory-too-long' : undefined}
              value={panel.editMemoryContent}
              oninput={(event) => (panel.editMemoryContent = event.currentTarget.value)}
            />
            {#if panel.memoryTooLong}
              <p id="memory-too-long" class="text-xs text-destructive">
                {MEMORY_CONTENT_LIMIT.toLocaleString(
                  'ja-JP',
                )}文字以内にしてください（現在{panel.editMemoryContent
                  .trim()
                  .length.toLocaleString('ja-JP')}文字）
              </p>
            {/if}
            <Select.Root
              class="w-full"
              aria-label="移動先"
              value={panel.editMemoryScope}
              onchange={(event) => (panel.editMemoryScope = event.currentTarget.value)}
            >
              {#each memoryMoveTargets(memory, memoryScopeOptions) as scope (scope)}
                <Select.Item value={scope}>{memoryScopeLabel(scope)}</Select.Item>
              {/each}
            </Select.Root>
            {#if moveTargetPreview(memory).length > 0}
              <p class="text-xs text-muted-foreground">移動後: {moveTargetPreview(memory)}</p>
            {/if}
            <div class="flex justify-end gap-1">
              <Button
                variant="ghost"
                size="sm"
                disabled={panel.saving}
                onclick={() => (panel.editingMemory = undefined)}
              >
                キャンセル
              </Button>
              <Button
                size="sm"
                disabled={panel.saving || panel.memoryTooLong || !panel.editMemoryContent.trim()}
                onclick={() => void panel.saveEdit(memory)}
              >
                保存
              </Button>
            </div>
          {:else}
            <p class="text-sm">{memory.content}</p>
            <p class="text-xs text-muted-foreground">{memorySourceLabel(memory)}</p>
            {#if
              (memory.source.kind === 'workspace' || memory.source.kind === 'agent') &&
              memory.source.entries !== undefined &&
              memory.source.available &&
              !panel.unavailableSources.has(memory.memoryId)
            }
              <div class="flex flex-col gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  class="justify-start px-0 text-xs"
                  aria-expanded={panel.sourceOpen === memory.memoryId}
                  onclick={() => void panel.openSource(memory)}
                >
                  {panel.sourceOpen === memory.memoryId ? '出典を閉じる' : '出典を開く'}
                </Button>
                {#if panel.sourceOpen === memory.memoryId}
                  {#if panel.sourceLoading}
                    <p class="text-xs text-muted-foreground">出典を確認中…</p>
                  {:else if panel.sourceError !== undefined}
                    <p class="text-xs text-muted-foreground">{panel.sourceError}</p>
                  {:else if panel.sourceQuote !== undefined}
                    {#if panel.sourceConversationName !== undefined}
                      <p class="text-xs text-muted-foreground">{panel.sourceConversationName}</p>
                    {/if}
                    <p class="rounded-md bg-muted p-2 text-xs">「{panel.sourceQuote}」</p>
                  {/if}
                {/if}
              </div>
            {/if}
            {#if panel.confirmDeleteMemory === memory.memoryId}
              <div
                class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 p-2 text-xs"
              >
                <span>このメモリを削除しますか？</span>
                <div class="flex gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    onclick={() => (panel.confirmDeleteMemory = undefined)}
                  >
                    キャンセル
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={panel.saving || archived}
                    onclick={() => void panel.deleteMemory(memory)}
                  >
                    削除する
                  </Button>
                </div>
              </div>
            {:else}
              <div class="flex justify-end gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={panel.saving || archived}
                  onclick={() => panel.startEdit(memory)}
                >
                  編集
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  class="rounded-full text-muted-foreground"
                  aria-label="メモリを削除"
                  disabled={panel.saving || archived}
                  onclick={() => void panel.deleteMemory(memory)}
                >
                  <Trash2 class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
                </Button>
              </div>
            {/if}
          {/if}
        </div>
      {:else}
        {#if memoriesQuery.current !== undefined}
          <p class="text-sm text-muted-foreground">まだメモリはありません。</p>
        {/if}
      {/each}
      {#if panel.next !== undefined}
        <Button
          variant="secondary"
          size="sm"
          disabled={panel.busy}
          onclick={() => void panel.loadMore()}
        >
          {panel.loadingMore ? '読み込み中…' : 'もっと見る'}
        </Button>
      {/if}
    </div>
  </Dialog.Content>
</Dialog.Root>
