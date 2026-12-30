<script lang="ts">
  import { goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import { SvelteMap } from 'svelte/reactivity'
  import { answerWithin } from '#shared/api/answer-within.js'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { readAgain } from '#shared/api/read-again.js'
  import { WORKSPACE_INSTRUCTIONS_MAX_LENGTH } from '#shared/config/message-limit.js'
  import { decodeAgentId } from '#shared/lib/agent-id-url.js'
  import { formatDayTime } from '#shared/lib/dates.js'
  import { useMount, watch } from '#shared/lib/effects/index.js'
  import { lengthIssue } from '#shared/lib/validation.js'
  import { Button } from '#shared/ui/button/index.js'
  import { Checkbox } from '#shared/ui/checkbox/index.js'
  import { ChoiceOption } from '#shared/ui/choice-option/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Folded } from '#shared/ui/folded/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as RadioGroup from '#shared/ui/radio-group/index.js'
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
    onrewrite,
    onchanged,
  }: {
    agentId: string
    requestId: string
    items: readonly HandoffView[]
    workspaces: readonly WorkspaceSummary[]
    agents: readonly AgentSummary[]
    onrewrite?:
      | ((
          item: HandoffView,
          selectedWorkspaceId: string | undefined,
          destination: string | undefined,
        ) => void)
      | undefined
    onchanged?: () => void | Promise<void>
  } = $props()

  const id = $props.id()
  const eligible = $derived(
    agents.filter((agent) => agent.kind === 'working' && agent.status === 'active'),
  )
  let editingKey = $state<string | undefined>()
  let editingRevision = $state(0)
  let name = $state('')
  let instructions = $state('')
  const instructionsIssue = $derived(lengthIssue(instructions, WORKSPACE_INSTRUCTIONS_MAX_LENGTH))
  let memberIds = $state<string[]>([])
  const selectedChoices = $state<Record<string, { revision: number; id: string }>>({})
  let busy = $state<string | undefined>()
  let failure = $state.raw<{ handoffKey: string; message: string }>()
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

  function cardLabel(item: HandoffView): string {
    const kind = item.action === 'open' ? 'ワークスペースを開く提案' : 'ワークスペースへの投稿提案'
    const destination =
      item.newWorkspace?.name ?? workspaceInfo(item.resultWorkspaceId ?? choiceFor(item))?.name
    return destination ? `${kind}: ${destination}` : kind
  }

  function memberNames(ids: readonly string[]): string {
    const names = ids
      .map((id) => agents.find((agent) => agent.agentId === id)?.displayName)
      .filter(Boolean)
    return names.length > 0 ? names.join('、') : 'メンバーなし'
  }

  function activity(item: HandoffDestination): string {
    const at = new Date(item.updatedAt).getTime()
    return Number.isNaN(at) ? '' : formatDayTime(at)
  }

  function startEdit(item: HandoffView): void {
    editingKey = item.handoffKey
    editingRevision = item.revision
    name = item.newWorkspace?.name ?? ''
    instructions = item.newWorkspace?.instructions ?? ''
    memberIds = [...(item.newWorkspace?.memberIds ?? [])]
    failure = undefined
  }

  function draftIsStale(item: HandoffView): boolean {
    return editingKey === item.handoffKey && editingRevision !== item.revision
  }

  function remember(view: HandoffView): void {
    if (view.sourceAgentId !== agentId || view.sourceRequestId !== requestId) return
    overrides = { ...overrides, [view.handoffKey]: view }
  }

  function cancelEdit(): void {
    editingKey = undefined
    failure = undefined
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
    failure = undefined
    const editing = editingKey === item.handoffKey
    try {
      const choice = item.newWorkspace !== undefined ? undefined : choiceFor(item)
      if (item.newWorkspace === undefined && choice === undefined) {
        throw new Error('続けるワークスペースを選択してください')
      }
      let revision = item.revision
      if (editing && item.newWorkspace) {
        const newWorkspace = { name: name.trim(), instructions: instructions.trim(), memberIds }
        if (!newWorkspace.name) throw new Error('ワークスペース名を入力してください')
        if (
          newWorkspace.name !== item.newWorkspace.name ||
          newWorkspace.instructions !== (item.newWorkspace.instructions ?? '') ||
          JSON.stringify(memberIds) !== JSON.stringify(item.newWorkspace.memberIds)
        ) {
          const updated = await answerWithin(
            updateHandoff({
              handoffKey: item.handoffKey,
              expectedRevision: revision,
              newWorkspace,
            }),
          )
          revision = updated.revision
          editingRevision = updated.revision
          remember(updated)
        }
      }
      const confirmed = await answerWithin(
        confirmHandoff({
          handoffKey: item.handoffKey,
          expectedRevision: revision,
          ...(item.newWorkspace === undefined && choice !== undefined
            ? { selectedWorkspaceId: choice }
            : {}),
        }),
      )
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
    } catch (error) {
      failure = { handoffKey: item.handoffKey, message: formatFailureReason(error) }
      void refresh()
    } finally {
      busy = undefined
    }
  }

  async function dismiss(item: HandoffView): Promise<void> {
    busy = item.handoffKey
    failure = undefined
    try {
      const dismissed = await answerWithin(
        dismissHandoff({
          handoffKey: item.handoffKey,
          expectedRevision: item.revision,
        }),
      )
      remember(dismissed)
      if (editingKey === item.handoffKey) cancelEdit()
      void refresh()
    } catch (error) {
      failure = { handoffKey: item.handoffKey, message: formatFailureReason(error) }
      void refresh()
    } finally {
      busy = undefined
    }
  }

  async function retry(item: HandoffView): Promise<void> {
    busy = item.handoffKey
    failure = undefined
    try {
      const next = await answerWithin(
        retryHandoff({
          handoffKey: item.handoffKey,
          expectedRevision: item.revision,
        }),
      )
      remember(next)
      await finishHandoffAction({
        confirmed: next,
        agentId,
        requestId,
        stillOnConversation,
        navigate: navigateDestination,
        refresh,
      })
    } catch (error) {
      failure = { handoffKey: item.handoffKey, message: formatFailureReason(error) }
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

{#snippet room(title: string, members: string | undefined, purpose: string | undefined)}
  <div class="mt-1 wrap-anywhere">
    <p>{title}</p>
    {#if members}<p class="text-xs text-muted-foreground">{members}</p>{/if}
    {#if purpose}
      <Folded class="mt-1 max-h-[4lh] whitespace-pre-wrap text-muted-foreground">{purpose}</Folded>
    {/if}
  </div>
{/snippet}

{#snippet request(item: HandoffView)}
  {#if item.action === 'send'}
    <div class="mt-2 rounded-lg bg-muted px-3 py-2">
      <Folded class="max-h-44 wrap-anywhere whitespace-pre-wrap">{item.requestText}</Folded>
    </div>
  {/if}
{/snippet}

{#snippet failed(item: HandoffView)}
  {#if failure?.handoffKey === item.handoffKey}
    <p class="mt-2 text-destructive" role="alert">{failure.message}</p>
  {/if}
{/snippet}

<div class="flex flex-col gap-2">
  {#each displayItems as item (item.handoffKey)}
    <section
      class="max-w-message rounded-xl border bg-card p-3 text-sm"
      aria-label={cardLabel(item)}
    >
      {#if item.state === 'proposed'}
        {const several = $derived(
          item.newWorkspace === undefined && item.candidateWorkspaceIds.length > 1,
        )}
        <p id={`${id}-${item.handoffKey}`} class="font-semibold">
          {item.newWorkspace
            ? item.action === 'open'
              ? 'ワークスペースを作成しますか？'
              : 'ワークスペースを作成して投稿しますか？'
            : item.action === 'open'
              ? `${several ? 'どの' : 'この'}ワークスペースを開きますか？`
              : `${several ? 'どの' : 'この'}ワークスペースに投稿しますか？`}
        </p>
        {#if item.newWorkspace !== undefined}
          {#if editingKey === item.handoffKey}
            <div class="mt-2 flex flex-col gap-3">
              <Field.Root>
                <Field.Label>ワークスペース名</Field.Label>
                <Input bind:value={name} />
              </Field.Root>
              <Field.Root invalid={instructionsIssue !== undefined}>
                <Field.Label>目的（任意）</Field.Label>
                <Textarea bind:value={instructions} rows={2} />
                <Field.Error message={instructionsIssue} />
              </Field.Root>
              <Field.Set class="gap-1">
                <Field.Legend>メンバー</Field.Legend>
                <div class="max-h-60 scrollbar-thin overflow-y-auto overscroll-contain">
                  {#each eligible as agent (agent.agentId)}
                    <ChoiceOption label={agent.displayName}>
                      <Checkbox
                        checked={memberIds.includes(agent.agentId)}
                        onchange={() => toggleMember(agent.agentId)}
                      />
                    </ChoiceOption>
                  {/each}
                </div>
              </Field.Set>
            </div>
          {:else}
            {@render room(
              item.newWorkspace.name,
              memberNames(item.newWorkspace.memberIds),
              item.newWorkspace.instructions,
            )}
          {/if}
        {:else if several}
          <RadioGroup.Root
            class="mt-2 gap-1"
            aria-labelledby={`${id}-${item.handoffKey}`}
            bind:value={
              () => choiceFor(item) ?? '',
              (choice) =>
                (selectedChoices[item.handoffKey] = { revision: item.revision, id: choice })
            }
          >
            {#each item.candidateWorkspaceIds as candidate (candidate)}
              {const workspace = $derived(workspaceInfo(candidate))}
              <ChoiceOption
                label={workspaceName(candidate)}
                detail={
                  workspace &&
                  [
                    workspace.instructions,
                    [memberNames(workspace.memberIds), activity(workspace)]
                      .filter(Boolean)
                      .join(' · '),
                  ]
                    .filter(Boolean)
                    .join('\n')
                }
              >
                <RadioGroup.Item class="mt-0.5" value={candidate} />
              </ChoiceOption>
            {/each}
          </RadioGroup.Root>
        {:else if item.candidateWorkspaceIds.length === 1}
          {const candidate = $derived(item.candidateWorkspaceIds[0] ?? '')}
          {const workspace = $derived(workspaceInfo(candidate))}
          {@render room(
            workspaceName(candidate),
            workspace &&
              [memberNames(workspace.memberIds), activity(workspace)].filter(Boolean).join(' · '),
            workspace?.instructions,
          )}
        {/if}
        {@render request(item)}
        {#if draftIsStale(item)}
          <div class="mt-2 text-xs" role="alert">
            <p class="text-destructive">
              別の画面でこの提案が更新されました。最新の内容を読み込んでから確定してください。編集中の内容は破棄されます。
            </p>
          </div>
        {:else}
          {@render failed(item)}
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
              (editingKey === item.handoffKey && instructionsIssue !== undefined) ||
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
            {#if item.action === 'send' && onrewrite}
              <Button
                size="sm"
                variant="secondary"
                disabled={busy === item.handoffKey || (!item.newWorkspace && !choiceFor(item))}
                onclick={() => {
                  const selected = choiceFor(item)
                  onrewrite(
                    item,
                    selected,
                    item.newWorkspace?.name ?? workspaceInfo(selected)?.name,
                  )
                }}
              >
                書き直しを頼む
              </Button>
            {/if}
            {#if item.newWorkspace}
              <Button
                size="sm"
                variant="secondary"
                disabled={busy === item.handoffKey}
                onclick={() => startEdit(item)}
              >
                ワークスペースの設定を編集
              </Button>
            {/if}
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
        {@render request(item)}
        <p class="mt-2 text-xs text-destructive">
          {item.error ? formatFailureReason(item.error) : 'もう一度お試しください'}
        </p>
        {@render failed(item)}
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
            ? `${workspaceName(item.resultWorkspaceId)}${item.newWorkspace ? ' を作成しました' : ''}`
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
        {@render request(item)}
        <p class="mt-2 text-xs text-muted-foreground">
          {item.action === 'open'
            ? '終わらない場合は再試行してください。'
            : '終わらない場合は再試行してください。二重に投稿されることはありません。'}
        </p>
        {@render failed(item)}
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
        <p class="text-muted-foreground">提案を閉じました</p>
      {/if}
    </section>
  {/each}
</div>
