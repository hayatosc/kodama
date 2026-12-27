<script lang="ts">
  import { goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import { SvelteMap } from 'svelte/reactivity'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { readAgain } from '#shared/api/read-again.js'
  import { decodeAgentId } from '#shared/lib/agent-id-url.js'
  import { useMount, watch } from '#shared/lib/effects/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { Textarea } from '#shared/ui/textarea/index.js'
  import {
    confirmHandoff,
    dismissHandoff,
    handoffDestination,
    retryHandoff,
    updateHandoff,
  } from '../api/workspace.remote.js'
  import { finishHandoffAction, mergeHandoffOverrides } from '../model/handoff-confirm.js'
  import type {
    AgentSummary,
    HandoffDestination,
    HandoffView,
    WorkspaceSummary,
  } from '@kodama/agents/protocol'

  let {
    agentId,
    requestId,
    items = [],
    workspaces,
    agents,
    onchanged,
  }: {
    agentId: string
    requestId: string
    items: readonly HandoffView[]
    workspaces: readonly WorkspaceSummary[]
    agents: readonly AgentSummary[]
    onchanged?: () => void | Promise<void>
  } = $props()

  const eligible = $derived(
    agents.filter((agent) => agent.kind === 'working' && agent.status === 'active'),
  )
  let editingKey = $state<string | undefined>()
  let editingRevision = $state(0)
  let text = $state('')
  let summary = $state('')
  let name = $state('')
  let instructions = $state('')
  let memberIds = $state<string[]>([])
  const selectedChoices = $state<Record<string, { revision: number; id: string }>>({})
  let busy = $state<string | undefined>()
  let error = $state<string | undefined>()
  let overrides = $state<Record<string, HandoffView>>({})
  const displayItems = $derived(mergeHandoffOverrides(agentId, requestId, items, overrides))
  let active = true
  useMount(() => () => {
    active = false
  })

  const candidateIds = $derived(
    displayItems.flatMap((item) => (item.state === 'proposed' ? item.candidateWorkspaceIds : [])),
  )
  const destinations = $derived(
    new Map([...new Set(candidateIds)].map((id) => [id, handoffDestination(id)])),
  )
  const requestedRevisions = new SvelteMap<string, number>()
  watch(
    () =>
      workspaces.filter((room) => {
        const details = destinations.get(room.workspaceId)?.current
        return details && room.revision > details.revision
      }),
    (stale) => {
      for (const { workspaceId, revision } of stale) {
        const query = destinations.get(workspaceId)
        if (!query || requestedRevisions.get(workspaceId) === revision) continue
        requestedRevisions.set(workspaceId, revision)
        void readAgain(query)
      }
    },
  )

  function workspaceInfo(id: string | undefined): HandoffDestination | undefined {
    if (id === undefined) return undefined
    const details = destinations.get(id)?.current
    const live = workspaces.find((workspace) => workspace.workspaceId === id)
    if (!live || (details && details.revision >= live.revision)) return details ?? undefined
    return {
      workspaceId: id,
      revision: live.revision,
      name: live.name,
      instructions: details?.instructions ?? '',
      memberIds: live.members.map((member) => member.agentId),
      updatedAt: live.updatedAt,
    }
  }

  function workspaceName(id: string | undefined): string {
    return workspaceInfo(id)?.name ?? 'ワークスペース'
  }

  function memberNames(ids: readonly string[]): string {
    const names = ids
      .map((id) => agents.find((agent) => agent.agentId === id)?.displayName)
      .filter(Boolean)
    return names.length > 0 ? names.join('、') : 'メンバー未設定'
  }

  function activity(item: HandoffDestination): string {
    const date = new Date(item.updatedAt)
    if (Number.isNaN(date.getTime())) return ''
    return date.toLocaleString('ja-JP', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  }

  function startEdit(item: HandoffView): void {
    editingKey = item.handoffKey
    editingRevision = item.revision
    text = item.requestText
    summary = item.summary ?? ''
    name = item.newWorkspace?.name ?? ''
    instructions = item.newWorkspace?.instructions ?? ''
    memberIds = [...(item.newWorkspace?.memberIds ?? [])]
    error = undefined
  }

  /** Another tab changed the proposal, so confirming this draft would overwrite unseen edits. */
  function draftIsStale(item: HandoffView): boolean {
    return editingKey === item.handoffKey && editingRevision !== item.revision
  }

  function remember(view: HandoffView): void {
    if (view.sourceAgentId !== agentId || view.sourceRequestId !== requestId) return
    overrides = { ...overrides, [view.handoffKey]: view }
  }

  function cancelEdit(): void {
    editingKey = undefined
    error = undefined
    text = ''
    summary = ''
  }

  function toggleMember(id: string): void {
    memberIds = memberIds.includes(id)
      ? memberIds.filter((item) => item !== id)
      : [...memberIds, id]
  }

  function linkWorkspaceId(link: string): string {
    const url = new URL(link, 'http://local')
    return url.pathname.split('/').filter(Boolean).at(-1) ?? ''
  }

  function linkMessageId(link: string): string | undefined {
    return new URL(link, 'http://local').searchParams.get('message') ?? undefined
  }

  async function navigateDestination(link: string): Promise<void> {
    const workspaceId = linkWorkspaceId(link)
    const messageId = linkMessageId(link)
    if (messageId !== undefined) {
      await goto(
        resolve(`/(workspace)/workspaces/[workspaceId]?message=${encodeURIComponent(messageId)}`, {
          workspaceId,
        }),
        { reset: false },
      )
      return
    }
    await goto(resolve('/(workspace)/workspaces/[workspaceId]', { workspaceId }), { reset: false })
  }

  function sameSourcePath(): boolean {
    if (page.params.id !== undefined) return decodeAgentId(page.params.id) === agentId
    return page.url.pathname === '/' && agentId !== ''
  }

  function stillOnConversation(): boolean {
    return active && sameSourcePath()
  }

  function choiceFor(item: HandoffView): string | undefined {
    const local = selectedChoices[item.handoffKey]
    if (local?.revision === item.revision && item.candidateWorkspaceIds.includes(local.id))
      return local.id
    return (
      item.selectedWorkspaceId ??
      (item.candidateWorkspaceIds.length === 1 ? item.candidateWorkspaceIds[0] : undefined)
    )
  }

  async function refresh(): Promise<void> {
    const tasks: Promise<unknown>[] = []
    if (onchanged !== undefined) tasks.push(Promise.resolve().then(() => onchanged()))
    for (const query of destinations.values()) tasks.push(query.refresh())
    await Promise.allSettled(tasks)
  }

  async function saveAndConfirm(item: HandoffView): Promise<void> {
    busy = item.handoffKey
    error = undefined
    const editing = editingKey === item.handoffKey
    try {
      const nextText = editing ? text.trim() : item.requestText
      if (nextText.length === 0) throw new Error('依頼内容を入力してください')
      const nextSummary =
        item.action === 'send'
          ? editing
            ? summary.trim()
            : (item.summary ?? '')
          : (item.summary ?? '')
      const nextNew =
        item.newWorkspace === undefined
          ? undefined
          : editing
            ? {
                name: name.trim(),
                instructions: instructions.trim(),
                memberIds,
              }
            : item.newWorkspace
      const choice = item.newWorkspace !== undefined ? undefined : choiceFor(item)
      if (item.newWorkspace === undefined && choice === undefined) {
        throw new Error('続けるワークスペースを選択してください')
      }
      if (nextNew !== undefined && nextNew.name.length === 0) {
        throw new Error('ワークスペース名を入力してください')
      }
      let revision = item.revision
      if (editing) {
        const changed =
          nextText !== item.requestText ||
          nextSummary !== (item.summary ?? '') ||
          (nextNew !== undefined &&
            (nextNew.name !== item.newWorkspace?.name ||
              nextNew.instructions !== (item.newWorkspace?.instructions ?? '') ||
              JSON.stringify(nextNew.memberIds) !==
                JSON.stringify(item.newWorkspace?.memberIds ?? []))) ||
          (item.newWorkspace === undefined && choice !== item.selectedWorkspaceId)
        if (changed) {
          const updated = await updateHandoff({
            handoffKey: item.handoffKey,
            expectedRevision: revision,
            requestText: nextText,
            ...(item.action === 'send' ? { summary: nextSummary } : {}),
            ...(item.newWorkspace === undefined
              ? choice === undefined
                ? {}
                : { selectedWorkspaceId: choice }
              : { newWorkspace: nextNew }),
          })
          revision = updated.revision
          editingRevision = updated.revision
          remember(updated)
        }
      }
      const confirmed = await confirmHandoff({
        handoffKey: item.handoffKey,
        expectedRevision: revision,
        ...(item.newWorkspace === undefined && choice !== undefined
          ? { selectedWorkspaceId: choice }
          : {}),
      })
      remember(confirmed)
      editingKey = undefined
      await finishHandoffAction({
        confirmed,
        agentId,
        requestId,
        stillOnConversation,
        navigate: navigateDestination,
        refresh,
      })
    } catch (failure) {
      error = formatFailureReason(failure)
      void refresh()
    } finally {
      busy = undefined
    }
  }

  async function dismiss(item: HandoffView): Promise<void> {
    busy = item.handoffKey
    error = undefined
    try {
      const dismissed = await dismissHandoff({
        handoffKey: item.handoffKey,
        expectedRevision: item.revision,
      })
      remember(dismissed)
      if (editingKey === item.handoffKey) cancelEdit()
      void refresh()
    } catch (failure) {
      error = formatFailureReason(failure)
      void refresh()
    } finally {
      busy = undefined
    }
  }

  async function retry(item: HandoffView): Promise<void> {
    busy = item.handoffKey
    error = undefined
    try {
      const next = await retryHandoff({
        handoffKey: item.handoffKey,
        expectedRevision: item.revision,
      })
      remember(next)
      await finishHandoffAction({
        confirmed: next,
        agentId,
        requestId,
        stillOnConversation,
        navigate: navigateDestination,
        refresh,
      })
    } catch (failure) {
      error = formatFailureReason(failure)
      void refresh()
    } finally {
      busy = undefined
    }
  }

  function openReceipt(item: HandoffView): void {
    if (item.destinationLink === undefined) return
    void navigateDestination(item.destinationLink)
  }
</script>

<div class="flex flex-col gap-2">
  {#each displayItems as item (item.handoffKey)}
    <section
      class="max-w-message rounded-2xl border bg-card p-3 text-sm shadow-sm"
      aria-label={
        item.action === 'open' ? 'ワークスペースを開く提案' : 'ワークスペースへの投稿提案'
      }
    >
      {#if item.state === 'proposed'}
        <p class="font-semibold">
          {item.action === 'open'
            ? 'このワークスペースを開きますか？'
            : 'このワークスペースに投稿しますか？'}
        </p>
        {#if item.newWorkspace !== undefined}
          {#if editingKey === item.handoffKey}
            <label class="mt-2 flex flex-col gap-1">
              <span class="text-xs text-muted-foreground">新しいワークスペースの名前</span>
              <Input bind:value={name} aria-label="ワークスペース名" />
            </label>
            <label class="mt-2 flex flex-col gap-1">
              <span class="text-xs text-muted-foreground">目的</span>
              <Textarea bind:value={instructions} rows={2} aria-label="ワークスペースの目的" />
            </label>
            <fieldset class="mt-2">
              <legend class="text-xs text-muted-foreground">担当エージェント</legend>
              <div class="mt-1 flex flex-wrap gap-2">
                {#each eligible as agent (agent.agentId)}
                  <label class="flex items-center gap-1 text-xs">
                    <input
                      type="checkbox"
                      checked={memberIds.includes(agent.agentId)}
                      onchange={() => toggleMember(agent.agentId)}
                    />
                    {agent.displayName}
                  </label>
                {/each}
              </div>
            </fieldset>
          {:else}
            <p class="mt-1 text-xs text-muted-foreground">
              新規: {item.newWorkspace.name} · 担当 {memberNames(item.newWorkspace.memberIds)}
            </p>
            {#if item.newWorkspace.instructions}
              <p class="mt-1 text-muted-foreground">{item.newWorkspace.instructions}</p>
            {/if}
          {/if}
        {:else if item.candidateWorkspaceIds.length > 1}
          <fieldset class="mt-2">
            <legend class="text-xs text-muted-foreground">続けるワークスペースを選択</legend>
            <div class="mt-1 flex flex-col gap-1">
              {#each item.candidateWorkspaceIds as id (id)}
                {const workspace = $derived(workspaceInfo(id))}
                <label class="flex items-start gap-2 rounded-lg border p-2 text-xs">
                  <input
                    type="radio"
                    name={`handoff-${item.handoffKey}`}
                    checked={choiceFor(item) === id}
                    onchange={() => {
                      selectedChoices[item.handoffKey] = { revision: item.revision, id }
                    }}
                  />
                  <span>
                    <span class="font-semibold">{workspaceName(id)}</span>
                    {#if workspace?.instructions}
                      <span class="block text-muted-foreground">{workspace.instructions}</span>
                    {/if}
                    <span class="block text-muted-foreground">
                      {workspace ? memberNames(workspace.memberIds) : ''}
                      {workspace && activity(workspace) ? ` · ${activity(workspace)}` : ''}
                    </span>
                  </span>
                </label>
              {/each}
            </div>
          </fieldset>
        {:else if item.candidateWorkspaceIds.length === 1}
          {const id = $derived(item.candidateWorkspaceIds[0] ?? '')}
          {const workspace = $derived(workspaceInfo(id))}
          <p class="mt-1 text-xs text-muted-foreground">
            {workspaceName(id)}
            {workspace ? ` · ${memberNames(workspace.memberIds)}` : ''}
            {workspace && activity(workspace) ? ` · ${activity(workspace)}` : ''}
          </p>
          {#if workspace?.instructions}
            <p class="mt-1 text-muted-foreground">{workspace.instructions}</p>
          {/if}
        {/if}
        {#if editingKey === item.handoffKey}
          <label class="mt-2 flex flex-col gap-1">
            <span class="text-xs text-muted-foreground">
              {item.action === 'send' ? '投稿する本文' : '依頼内容'}
            </span>
            <Textarea bind:value={text} rows={2} aria-label="依頼内容" />
          </label>
          {#if item.action === 'send'}
            <label class="mt-2 flex flex-col gap-1">
              <span class="text-xs text-muted-foreground">
                引き継ぐ要約（任意・別枠で渡されます）
              </span>
              <Textarea bind:value={summary} rows={2} aria-label="引き継ぐ要約" />
            </label>
          {/if}
        {:else}
          <p class="mt-2 whitespace-pre-wrap">{item.requestText}</p>
          {#if item.action === 'send' && item.summary}
            <p class="mt-1 text-xs text-muted-foreground">要約: {item.summary}</p>
          {/if}
        {/if}
        {#if draftIsStale(item)}
          <div class="mt-2 text-xs" role="alert">
            <p class="text-destructive">
              別の画面でこの提案が更新されました。最新の内容を読み込んでから確定してください。編集中の内容は破棄されます。
            </p>
            <p class="mt-1 whitespace-pre-wrap text-muted-foreground">
              最新の依頼内容: {item.requestText}
            </p>
          </div>
        {:else if error}
          <p class="mt-2 text-xs text-destructive" role="alert">{error}</p>
        {/if}
        <div class="mt-3 flex flex-wrap gap-2">
          {#if draftIsStale(item)}
            <Button size="sm" variant="secondary" onclick={() => startEdit(item)}>
              最新の内容を読み込む
            </Button>
          {/if}
          <Button
            size="sm"
            disabled={
              busy === item.handoffKey ||
              draftIsStale(item) ||
              (item.newWorkspace === undefined &&
                item.candidateWorkspaceIds.length > 1 &&
                choiceFor(item) === undefined)
            }
            onclick={() => void saveAndConfirm(item)}
          >
            {item.newWorkspace !== undefined
              ? item.action === 'open'
                ? '作成して開く'
                : '作成して投稿'
              : item.action === 'open'
                ? '開く'
                : '投稿する'}
          </Button>
          {#if editingKey === item.handoffKey}
            <Button
              size="sm"
              variant="ghost"
              disabled={busy === item.handoffKey}
              onclick={cancelEdit}
            >
              編集をやめる
            </Button>
          {:else}
            <Button
              size="sm"
              variant="secondary"
              disabled={busy === item.handoffKey}
              onclick={() => startEdit(item)}
            >
              編集
            </Button>
          {/if}
          <Button
            size="sm"
            variant="ghost"
            disabled={busy === item.handoffKey}
            onclick={() => void dismiss(item)}
          >
            ここに残る
          </Button>
        </div>
      {:else if item.state === 'failed'}
        <p class="font-semibold">
          {item.action === 'open' ? '開けませんでした' : '送信できませんでした'}
        </p>
        <p class="mt-2 whitespace-pre-wrap">{item.requestText}</p>
        {#if item.summary}
          <p class="mt-1 text-xs text-muted-foreground">要約: {item.summary}</p>
        {/if}
        <p class="mt-2 text-xs text-destructive">
          {item.error ? formatFailureReason(item.error) : 'もう一度お試しください'}
        </p>
        {#if error}
          <p class="mt-2 text-xs text-destructive" role="alert">{error}</p>
        {/if}
        <div class="mt-3 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={busy === item.handoffKey}
            onclick={() => void retry(item)}
          >
            再試行
          </Button>
        </div>
      {:else if item.state === 'opened' || item.state === 'sent'}
        <p class="font-semibold">
          {item.state === 'opened'
            ? `${workspaceName(item.resultWorkspaceId)} を開きました`
            : `${workspaceName(item.resultWorkspaceId)} に投稿しました`}
        </p>
        {#if item.needsMemberSelection}
          <p class="mt-1 text-muted-foreground" role="status">
            回答するメンバーが決まりませんでした。投稿を開き、宛先を指定して返信してください。
          </p>
        {/if}
        {#if item.destinationLink}
          <a
            class="mt-2 inline-block text-primary underline"
            href={
              linkMessageId(item.destinationLink) !== undefined
                ? resolve(
                    `/(workspace)/workspaces/[workspaceId]?message=${encodeURIComponent(linkMessageId(item.destinationLink) ?? '')}`,
                    { workspaceId: linkWorkspaceId(item.destinationLink) },
                  )
                : resolve('/(workspace)/workspaces/[workspaceId]', {
                    workspaceId: linkWorkspaceId(item.destinationLink),
                  })
            }
            onclick={(event) => {
              if (
                event.button !== 0 ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              )
                return
              event.preventDefault()
              openReceipt(item)
            }}
          >
            {item.state === 'opened' ? 'ワークスペースを開く' : '投稿を開く'}
          </a>
        {/if}
      {:else if item.state === 'sending'}
        <p class="text-muted-foreground">{item.action === 'open' ? '開いています…' : '送信中…'}</p>
        <p class="mt-2 whitespace-pre-wrap">{item.requestText}</p>
        <p class="mt-2 text-xs text-muted-foreground">
          {item.action === 'open'
            ? '終わらない場合は再試行してください。'
            : '終わらない場合は再試行してください。二重に投稿されることはありません。'}
        </p>
        {#if error}
          <p class="mt-2 text-xs text-destructive" role="alert">{error}</p>
        {/if}
        <div class="mt-3 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={busy === item.handoffKey}
            onclick={() => void retry(item)}
          >
            再試行
          </Button>
        </div>
      {:else if item.state === 'dismissed'}
        <p class="text-muted-foreground">ここに残りました</p>
      {/if}
    </section>
  {/each}
</div>
