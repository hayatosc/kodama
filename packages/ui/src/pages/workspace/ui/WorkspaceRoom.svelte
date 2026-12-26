<script lang="ts">
  import Archive from '@lucide/svelte/icons/archive'
  import ArchiveRestore from '@lucide/svelte/icons/archive-restore'
  import ArrowLeft from '@lucide/svelte/icons/arrow-left'
  import Info from '@lucide/svelte/icons/info'
  import Pencil from '@lucide/svelte/icons/pencil'
  import Plus from '@lucide/svelte/icons/plus'
  import Reply from '@lucide/svelte/icons/reply'
  import Send from '@lucide/svelte/icons/send'
  import Square from '@lucide/svelte/icons/square'
  import UsersRound from '@lucide/svelte/icons/users-round'
  import X from '@lucide/svelte/icons/x'
  import { isHttpError } from '@sveltejs/kit'
  import { tick } from 'svelte'
  import { on } from 'svelte/events'
  import { MediaQuery } from 'svelte/reactivity'
  import { AgentAvatar, agentIdentity, isListed } from '#entities/agent/index.js'
  import { loadStreamdown, Message } from '#entities/message/index.js'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { useMount, watch } from '#shared/lib/effects/index.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import * as Drawer from '#shared/ui/drawer/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { Textarea } from '#shared/ui/textarea/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import {
    archiveWorkspace,
    changeWorkspaceMembers,
    restoreWorkspace,
    retryWorkspaceTurn,
    sendWorkspaceMessage,
    stopWorkspace,
    updateWorkspace,
  } from '../api/workspace.remote.js'
  import {
    memberActive,
    repeatsPendingSend,
    resolveRoomRecipients,
    singleMemberReplacementNeeded,
    type PendingSend,
  } from '../model/member-selection.js'
  import type { createWorkspaceRoomState } from '../model/room-state.svelte.js'
  import type { AgentSummary, WorkspaceMemberView } from '@kodama/agents/protocol'
  import type { Attachment } from 'svelte/attachments'

  let {
    workspaceId,
    refreshAgents,
    room,
    agents,
    mainAgentId,
    onback,
    onupdated,
  }: {
    workspaceId: string
    refreshAgents?: () => Promise<AgentSummary[]>
    room: ReturnType<typeof createWorkspaceRoomState>
    agents: readonly AgentSummary[]
    mainAgentId?: string
    onback?: () => void
    onupdated?: () => void
  } = $props()

  const phone = new MediaQuery('(width < 64rem)', false)
  const workspace = $derived(room.workspace)
  const messages = $derived(room.messages)
  const turns = $derived(room.turns)
  const activeMembers = $derived(
    workspace?.members.filter((member) =>
      memberActive(member.agentId, agents, workspace.members),
    ) ?? [],
  )
  const memberMap = $derived(
    new Map((workspace?.members ?? []).map((member) => [member.agentId, member])),
  )
  const activeTurns = $derived(
    turns.filter((turn) => turn.state === 'pending' || turn.state === 'running'),
  )
  const archived = $derived(workspace?.status === 'archived')

  const draft = $derived(room.draft(workspaceId))
  let sending = $state(false)
  let pickerOpen = $state(false)
  let detailsOpen = $state(false)
  let editOpen = $state(false)
  let editBase = $state.raw({ name: '', instructions: '' })
  let editName = $state('')
  let editInstructions = $state('')
  let saving = $state(false)
  let scrollBox: HTMLDivElement | null = $state(null)
  let composerBox: HTMLTextAreaElement | null = $state(null)
  let scroller: HTMLElement | undefined
  let followingLatest = $state(true)
  let Streamdown = $state.raw<Awaited<ReturnType<typeof loadStreamdown>> | 'failed'>()
  let loadingFormatting = false
  const hasAgentProse = $derived(
    messages.some((message) => message.actor.kind === 'agent') ||
      turns.some((turn) => (turn.partialText?.length ?? 0) > 0),
  )
  async function loadFormatting(): Promise<void> {
    if (loadingFormatting || Streamdown !== undefined) return
    loadingFormatting = true
    try {
      Streamdown = await loadStreamdown()
    } catch {
      Streamdown = 'failed'
    } finally {
      loadingFormatting = false
    }
  }
  watch(
    () => hasAgentProse,
    (needed) => {
      if (needed) void loadFormatting()
    },
  )
  let pageVisible = $state(
    typeof document !== 'undefined' && document.visibilityState === 'visible',
  )

  useMount(() => {
    const update = () => {
      pageVisible = document.visibilityState === 'visible'
    }
    return on(document, 'visibilitychange', update)
  })

  const followLatest: Attachment<HTMLElement> = (content) => {
    const viewport = content.parentElement
    if (!viewport) return
    scroller = viewport
    let following = followingLatest
    let followedTop = 0
    const setFollowing = (value: boolean) => {
      following = value
      if (followingLatest !== value) followingLatest = value
    }
    const updatePosition = () => {
      if (!following) return
      viewport.scrollTop = viewport.scrollHeight
      followedTop = viewport.scrollTop
    }
    const onscroll = () => {
      if (following && viewport.scrollTop === followedTop) return
      setFollowing(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1)
    }
    const observer = new ResizeObserver(updatePosition)
    observer.observe(content)
    observer.observe(viewport)
    const stopScroll = on(viewport, 'scroll', onscroll)
    updatePosition()
    return () => {
      if (scroller === viewport) scroller = undefined
      stopScroll()
      observer.disconnect()
    }
  }

  function jumpToLatest(): void {
    const viewport = scroller
    if (!viewport) return
    viewport.scrollTop = viewport.scrollHeight
    followingLatest = true
  }

  watch(
    () =>
      `${room.loaded}:${workspace?.lastMessageSeq ?? 0}:${room.readPosition}:${followingLatest}:${pageVisible}`,
    () => {
      if (!room.loaded || workspace === undefined || !followingLatest || !pageVisible) return
      if (workspace.lastMessageSeq > room.readPosition) void room.markRead(workspace.lastMessageSeq)
    },
  )

  watch(
    () => pageVisible,
    (visible) => {
      if (!visible || !room.loaded || workspace === undefined) return
      room.retryBlockedRead()
      if (!followingLatest) return
      if (workspace.lastMessageSeq > room.readPosition) void room.markRead(workspace.lastMessageSeq)
    },
  )

  watch(
    () =>
      agents
        .filter((agent) => agent.status === 'active')
        .map((agent) => agent.agentId)
        .join('\u0000'),
    () => {
      room.setAgentRegistry(
        agents.filter((agent) => agent.status === 'active').map((agent) => agent.agentId),
      )
    },
  )

  function memberLook(member: Pick<WorkspaceMemberView, 'agentId' | 'avatar'>) {
    return agentIdentity(
      member.agentId,
      { kind: 'working', main: member.agentId === mainAgentId },
      member.avatar,
    )
  }

  function agentLook(agentId: string) {
    const member = memberMap.get(agentId)
    if (member !== undefined) return { member, look: memberLook(member) }
    const summary = agents.find((agent) => agent.agentId === agentId)
    if (summary !== undefined) {
      return {
        member: {
          agentId,
          displayName: summary.displayName,
          status: summary.status,
          avatar: summary.avatar,
        },
        look: agentIdentity(
          agentId,
          { kind: summary.kind, main: agentId === mainAgentId },
          summary.avatar,
        ),
      }
    }
    return {
      member: { agentId, displayName: '削除されたエージェント', status: 'deleted' as const },
      look: agentIdentity(agentId, { kind: 'working' }),
    }
  }

  function messageById(messageId: string | undefined) {
    if (messageId === undefined) return undefined
    return messages.find((message) => message.messageId === messageId)
  }

  function authorName(messageId: string | undefined): string {
    const target = messageById(messageId)
    if (target === undefined) return ''
    if (target.actor.kind === 'operator') return 'あなた'
    if (target.actor.kind === 'agent') return target.actor.displayName
    return 'システム'
  }

  function snippet(text: string): string {
    return text.length > 48 ? `${text.slice(0, 48)}…` : text
  }

  function mentionNames(agentIds: readonly string[]): string {
    return agentIds.map((agentId) => `@${agentLook(agentId).member.displayName}`).join(' ')
  }

  function setDraft(value: string): void {
    room.setDraft(workspaceId, value)
  }

  function messageTurns(messageId: string) {
    return turns.filter((turn) => turn.messageId === messageId)
  }

  function isLatestAttempt(turn: { messageId: string; agentId: string; attempt: number }): boolean {
    return !turns.some(
      (other) =>
        other.messageId === turn.messageId &&
        other.agentId === turn.agentId &&
        other.attempt > turn.attempt,
    )
  }

  function retryable(turn: { state: string; messageId: string; agentId: string; attempt: number }) {
    return (
      (turn.state === 'failed' || turn.state === 'cancelled') &&
      isLatestAttempt(turn) &&
      !archived &&
      activeMembers.some((member) => member.agentId === turn.agentId)
    )
  }

  async function send(forcedMention?: string): Promise<void> {
    const id = workspaceId
    if (sending || archived || room.workspaceId !== id) return
    const draftBefore = room.draft(id)
    const replyBefore = room.replyTarget(id)
    const mentionsBefore = room.mentions(id)
    const content = draft.trim()
    if (content.length === 0) return
    const lostRecipients = room.lostRecipients(id)
    const selection = (mentionsBefore.length > 0 ? mentionsBefore : lostRecipients).slice(0, 1)
    const replyToMessageId = replyBefore?.messageId
    const pending = room.pendingSend(id)
    sending = true
    try {
      if (
        pending !== undefined &&
        repeatsPendingSend(pending, { content, selection, picked: forcedMention, replyToMessageId })
      ) {
        await deliver(id, pending, { draftBefore, mentionsBefore })
        return
      }
      let latestAgents: readonly AgentSummary[]
      try {
        latestAgents = refreshAgents === undefined ? agents : await refreshAgents()
      } catch {
        toast('メッセージを送信できません', {
          description: 'メンバーの状態を確認できませんでした。時間をおいてもう一度お試しください。',
          variant: 'destructive',
        })
        return
      }
      if (room.workspaceId !== id) return
      const currentMembers = room.workspace?.members ?? []
      const resolution = resolveRoomRecipients(
        forcedMention === undefined ? mentionsBefore.slice(0, 1) : [forcedMention],
        replyBefore?.actor.kind === 'agent' ? replyBefore.actor.agentId : undefined,
        latestAgents,
        currentMembers,
        lostRecipients.length > 0,
      )
      if (resolution.kind === 'picker') {
        pickerOpen = true
        return
      }
      if (resolution.kind === 'unavailable') {
        toast('メッセージを送信できません', {
          description:
            resolution.reason === 'mention'
              ? '宛先のメンバーは現在利用できないため送信できません。宛先を確認してから送信してください。'
              : resolution.reason === 'reply'
                ? '返信先のメンバーは現在利用できないため送信できません。返信先を解除してから送信してください。'
                : '現在送信できるメンバーがいません。',
          variant: 'destructive',
        })
        return
      }
      const request: PendingSend = {
        requestId: crypto.randomUUID(),
        content,
        mentions: resolution.mentions,
        selection,
        ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
      }
      room.setPendingSend(id, request)
      await deliver(id, request, { draftBefore, mentionsBefore })
    } finally {
      sending = false
    }
  }

  async function deliver(
    id: string,
    request: PendingSend,
    composer: { draftBefore: string; mentionsBefore: readonly string[] },
  ): Promise<void> {
    const { requestId, content, mentions, replyToMessageId } = request
    const { draftBefore, mentionsBefore } = composer
    pickerOpen = false
    try {
      const result = await sendWorkspaceMessage({
        workspaceId: id,
        requestId,
        content,
        ...(mentions.length > 0 ? { mentions } : {}),
        ...(replyToMessageId !== undefined ? { replyToMessageId } : {}),
      })
      const ownsRequest = room.pendingSend(id)?.requestId === requestId
      room.applyEvent({ type: 'message', workspaceId: id, message: result.message })
      for (const turn of result.turns) room.applyEvent({ type: 'turn', workspaceId: id, turn })
      room.clearPendingSend(id, requestId)
      if (result.needsMemberSelection) {
        if (ownsRequest && room.draft(id) === draftBefore) room.setDraft(id, '')
        toast('メッセージの宛先を確定できませんでした', {
          description: '送信済みのメッセージに返信して宛先を選んでください。',
          variant: 'destructive',
        })
        return
      }
      if (!ownsRequest) return
      if (room.draft(id) === draftBefore) room.setDraft(id, '')
      const mentionsNow = room.mentions(id)
      if (
        mentionsNow.length === mentionsBefore.length &&
        mentionsNow.every((agentId, index) => agentId === mentionsBefore[index])
      ) {
        room.setMentions(id, [])
      }
      if (room.replyTarget(id)?.messageId === replyToMessageId) {
        room.setReplyTarget(id, undefined)
      }
    } catch (error) {
      // The service looks up the request before it checks anything else, so a refusal means the
      // message was never saved and the next attempt may choose recipients again.
      if (isHttpError(error, 400)) room.clearPendingSend(id, requestId)
      toast('メッセージを送信できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    }
  }

  async function stopAll(): Promise<void> {
    const id = workspaceId
    try {
      const stopped = await stopWorkspace({ workspaceId: id })
      for (const turn of stopped.turns) room.applyEvent({ type: 'turn', workspaceId: id, turn })
    } catch (error) {
      toast('返信を停止できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    }
  }

  async function retry(turnId: string): Promise<void> {
    const id = workspaceId
    try {
      const result = await retryWorkspaceTurn({
        workspaceId: id,
        requestId: crypto.randomUUID(),
        turnId,
      })
      room.applyEvent({ type: 'turn', workspaceId: id, turn: result.turn })
    } catch (error) {
      toast('返信を再試行できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    }
  }

  function toggleMention(agentId: string): void {
    const current = room.mentions(workspaceId)
    room.setMentions(workspaceId, current.length === 1 && current[0] === agentId ? [] : [agentId])
  }

  function replyTo(message: (typeof messages)[number]): void {
    const current = room.replyTarget(workspaceId)
    room.setReplyTarget(workspaceId, current?.messageId === message.messageId ? undefined : message)
    void tick().then(() => composerBox?.focus())
  }

  function openEdit(): void {
    if (workspace === undefined) return
    editBase = { name: workspace.name, instructions: workspace.instructions }
    editName = editBase.name
    editInstructions = editBase.instructions
    editOpen = true
  }

  async function saveEdit(): Promise<void> {
    const id = workspaceId
    if (workspace === undefined || saving) return
    // Send only what was edited here, so an edit made elsewhere to the other field is kept.
    const change = {
      ...(editName.trim() === editBase.name ? {} : { name: editName }),
      ...(editInstructions === editBase.instructions ? {} : { instructions: editInstructions }),
    }
    if (Object.keys(change).length === 0) {
      editOpen = false
      return
    }
    saving = true
    try {
      const updated = await updateWorkspace({
        workspaceId: id,
        requestId: crypto.randomUUID(),
        ...change,
      })
      room.setWorkspace(updated)
      if (room.workspaceId === id) editOpen = false
      onupdated?.()
    } catch (error) {
      toast('Workspace を更新できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    } finally {
      saving = false
    }
  }

  async function toggleArchive(): Promise<void> {
    const id = workspaceId
    const wasArchived = archived
    if (workspace === undefined || saving) return
    saving = true
    try {
      const updated = wasArchived
        ? await restoreWorkspace({ workspaceId: id, requestId: crypto.randomUUID() })
        : await archiveWorkspace({ workspaceId: id, requestId: crypto.randomUUID() })
      room.setWorkspace(updated)
      onupdated?.()
    } catch (error) {
      toast(
        wasArchived ? 'Workspace を復元できませんでした' : 'Workspace をアーカイブできませんでした',
        {
          description: formatFailureReason(error),
          variant: 'destructive',
        },
      )
    } finally {
      saving = false
    }
  }

  async function saveMembers(memberIds: string[]): Promise<void> {
    const id = workspaceId
    if (workspace === undefined || saving) return
    saving = true
    try {
      const updated = await changeWorkspaceMembers({
        workspaceId: id,
        requestId: crypto.randomUUID(),
        memberIds,
        expectedMemberIds: workspace.members.map((member) => member.agentId),
      })
      room.setWorkspace(updated)
      onupdated?.()
    } catch (error) {
      toast('メンバーを変更できませんでした', {
        description: formatFailureReason(error),
        variant: 'destructive',
      })
    } finally {
      saving = false
    }
  }

  function removeMember(agentId: string): void {
    if (workspace === undefined) return
    const next = workspace.members.map((member) => member.agentId).filter((id) => id !== agentId)
    if (next.length === 0) return
    void saveMembers(next)
  }

  async function addMember(agentId: string): Promise<void> {
    const id = workspaceId
    const currentWorkspace = workspace
    if (currentWorkspace === undefined) return
    const beforeReplace = singleMemberReplacementNeeded(currentWorkspace.members, agents)
    let latestAgents: readonly AgentSummary[]
    try {
      latestAgents = refreshAgents === undefined ? agents : await refreshAgents()
    } catch {
      toast('メンバーを変更できませんでした', {
        description: 'メンバーの状態を確認できませんでした。時間をおいてもう一度お試しください。',
        variant: 'destructive',
      })
      return
    }
    if (room.workspaceId !== id || workspace === undefined) return
    const afterReplace = singleMemberReplacementNeeded(workspace.members, latestAgents)
    if (afterReplace !== beforeReplace) {
      toast('メンバーを変更できませんでした', {
        description: 'メンバーの状態が変わりました。内容を確認してからもう一度お試しください。',
        variant: 'destructive',
      })
      return
    }
    if (afterReplace) {
      await saveMembers([agentId])
      return
    }
    await saveMembers([...workspace.members.map((member) => member.agentId), agentId])
  }

  const replaceSingleMember = $derived(
    workspace === undefined ? false : singleMemberReplacementNeeded(workspace.members, agents),
  )

  const availableToAdd = $derived(
    agents.filter(
      (agent) =>
        agent.kind === 'working' &&
        agent.status === 'active' &&
        isListed(agent) &&
        !(workspace?.members.some((member) => member.agentId === agent.agentId) ?? false),
    ),
  )

  const replyTarget = $derived(room.replyTarget(workspaceId))
  const mentions = $derived(room.mentions(workspaceId))
  const canSend = $derived(draft.trim().length > 0 && !sending && !archived)
</script>

{#snippet prose(content: string, streaming = false)}
  {#if typeof Streamdown === 'function'}
    <Streamdown {content} {streaming} />
  {:else}
    <p class="whitespace-pre-wrap">{content}</p>
  {/if}
{/snippet}

{#snippet memberPanel()}
  {#if workspace !== undefined}
    <div class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4">
      <section class="flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <h2 class="text-xs font-normal text-muted-foreground">Workspace</h2>
          <div class="flex items-center gap-1">
            {#if !archived}
              <Button
                variant="ghost"
                size="icon-sm"
                class="rounded-full text-muted-foreground"
                aria-label="Workspace を編集"
                onclick={openEdit}
              >
                <Pencil class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
              </Button>
            {/if}
            <Button
              variant="ghost"
              size="icon-sm"
              class="rounded-full text-muted-foreground"
              aria-label={archived ? 'Workspace を復元' : 'Workspace をアーカイブ'}
              disabled={saving}
              onclick={() => void toggleArchive()}
            >
              {#if archived}
                <ArchiveRestore class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
              {:else}
                <Archive class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
              {/if}
            </Button>
          </div>
        </div>
        {#if workspace.instructions.trim().length > 0}
          <p class="text-sm/6 whitespace-pre-wrap text-muted-foreground">
            {workspace.instructions}
          </p>
        {/if}
        {#if archived}
          <p class="text-sm text-muted-foreground">アーカイブ済みです。履歴は読めます。</p>
        {/if}
      </section>

      <section class="flex flex-col gap-2">
        <h2 class="text-xs font-normal text-muted-foreground">メンバー</h2>
        <ul class="flex flex-col gap-1">
          {#each workspace.members as member (member.agentId)}
            {const info = $derived(agentLook(member.agentId))}
            <li class="flex items-center gap-2.5 rounded-lg px-1 py-1.5">
              <AgentAvatar {...info.look} size={32} badge={false} />
              <span class="min-w-0 flex-1">
                <span class="block truncate text-sm font-semibold">{member.displayName}</span>
                <span class="block text-xs text-muted-foreground">
                  {member.status === 'active'
                    ? '参加中'
                    : member.status === 'paused'
                      ? '一時停止中'
                      : '利用不可'}
                </span>
              </span>
              {#if workspace.members.length > 1 && !archived}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  class="rounded-full text-muted-foreground"
                  aria-label={`${member.displayName} を外す`}
                  disabled={saving}
                  onclick={() => removeMember(member.agentId)}
                >
                  <X class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
                </Button>
              {/if}
            </li>
          {/each}
        </ul>
        {#if !archived && availableToAdd.length > 0}
          <div class="flex flex-col gap-1 pt-1">
            <p class="px-1 text-xs text-muted-foreground">
              {replaceSingleMember ? '置き換え' : '追加'}
            </p>
            {#each availableToAdd as agent (agent.agentId)}
              {const look = $derived(
                agentIdentity(
                  agent.agentId,
                  { kind: agent.kind, main: agent.agentId === mainAgentId },
                  agent.avatar,
                ),
              )}
              <button
                type="button"
                class="flex items-center gap-2.5 rounded-lg px-1 py-1.5 text-start hover:bg-accent"
                disabled={saving}
                onclick={() => void addMember(agent.agentId)}
              >
                <AgentAvatar {...look} size={32} badge={false} />
                <span class="min-w-0 flex-1 truncate text-sm">{agent.displayName}</span>
                <Plus
                  class="size-3.5 text-muted-foreground"
                  aria-hidden="true"
                  strokeWidth={1.75}
                />
              </button>
            {/each}
          </div>
        {/if}
      </section>
    </div>
  {/if}
{/snippet}

<div class="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
  <header class="flex shrink-0 items-center gap-2 border-b px-4 py-2 sm:px-6">
    {#if onback && phone.current}
      <Button
        variant="ghost"
        size="icon-sm"
        class="rounded-full"
        aria-label="一覧に戻る"
        onclick={onback}
      >
        <ArrowLeft aria-hidden="true" strokeWidth={1.75} />
      </Button>
    {/if}
    <div class="flex min-w-0 flex-1 items-baseline gap-2">
      <h1 class="min-w-0 truncate text-lg/6 font-semibold tracking-tight">
        {workspace?.name ?? 'Workspace'}
      </h1>
      {#if workspace?.status === 'archived'}
        <span class="shrink-0 text-xs text-muted-foreground">アーカイブ済み</span>
      {:else if workspace?.working}
        <span class="shrink-0 text-xs text-muted-foreground">返信中</span>
      {/if}
    </div>
    <Button
      variant="ghost"
      size="icon"
      class="rounded-full xl:hidden"
      aria-label="メンバーと詳細"
      aria-haspopup="dialog"
      onclick={() => (detailsOpen = true)}
    >
      <Info aria-hidden="true" strokeWidth={1.75} />
    </Button>
  </header>

  <div class="flex min-h-0 flex-1">
    <div class="flex min-w-0 flex-1 flex-col">
      <div class="relative flex min-h-0 flex-1 flex-col">
        <div bind:this={scrollBox} class="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
          <div {@attach followLatest} class="flex min-h-full flex-col gap-4">
            {#if !room.loaded}
              <p class="py-10 text-center text-sm text-muted-foreground">読み込み中…</p>
            {:else if messages.length === 0}
              <div class="flex flex-col items-center gap-2 py-16 text-center">
                <UsersRound
                  class="size-8 text-muted-foreground"
                  aria-hidden="true"
                  strokeWidth={1.5}
                />
                <p class="text-sm text-muted-foreground">最初のメッセージを送ってみましょう。</p>
              </div>
            {:else}
              {#if room.hasOlder}
                <div class="flex justify-center">
                  <Button
                    variant="ghost"
                    size="sm"
                    class="rounded-full"
                    disabled={room.loadingOlder}
                    onclick={() => void room.loadOlder()}
                  >
                    {room.loadingOlder ? '読み込み中…' : '以前のメッセージを読み込む'}
                  </Button>
                </div>
              {/if}
              <ol class="flex flex-col gap-4">
                {#each messages as message (message.messageId)}
                  {const target = $derived(messageById(message.replyToMessageId))}
                  {const turnItems = $derived(messageTurns(message.messageId))}
                  <li class="flex flex-col gap-2">
                    <div
                      class={cn(
                        'group flex flex-col gap-1',
                        message.actor.kind === 'operator' ? 'items-end' : 'items-start',
                      )}
                    >
                      {#if
                        target !== undefined &&
                        (message.actor.kind === 'operator' || target.seq < message.seq - 1)
                      }
                        <p class="max-w-3/4 truncate text-xs text-muted-foreground">
                          返信先: {authorName(target.messageId)} — {snippet(target.content)}
                        </p>
                      {/if}
                      {#if message.actor.kind === 'operator'}
                        {#if message.mentions.length > 0}
                          <p class="max-w-3/4 truncate text-xs text-muted-foreground">
                            宛先: {mentionNames(message.mentions)}
                          </p>
                        {/if}
                        <div class="flex items-end gap-1">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            class="rounded-full text-muted-foreground opacity-70 group-hover:opacity-100"
                            aria-label="このメッセージに返信"
                            onclick={() => replyTo(message)}
                          >
                            <Reply class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
                          </Button>
                          <Message role="user" class="ms-0">{message.content}</Message>
                        </div>
                      {:else if message.actor.kind === 'agent'}
                        {const info = $derived(agentLook(message.actor.agentId))}
                        <div class="flex items-start gap-1">
                          <Message
                            role="peer"
                            from={{ ...info.look, name: message.actor.displayName, pose: 'idle' }}
                          >
                            {@render prose(message.content)}
                          </Message>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            class="rounded-full text-muted-foreground opacity-70 group-hover:opacity-100"
                            aria-label="このメッセージに返信"
                            onclick={() => replyTo(message)}
                          >
                            <Reply class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
                          </Button>
                        </div>
                      {:else}
                        <p class="rounded-2xl bg-muted px-3.5 py-2 text-sm text-muted-foreground">
                          {message.content}
                        </p>
                      {/if}
                    </div>

                    {#each turnItems as turn (turn.turnId)}
                      {const info = $derived(agentLook(turn.agentId))}
                      {#if turn.state === 'running' || turn.state === 'pending'}
                        {#if turn.partialText !== undefined && turn.partialText.length > 0}
                          <Message
                            role="peer"
                            from={{ ...info.look, name: info.member.displayName, pose: 'idle' }}
                            streaming
                          >
                            {@render prose(turn.partialText, true)}
                          </Message>
                        {:else if turn.state === 'running'}
                          <Message role="thinking" typing>
                            {info.member.displayName} が返信中…
                          </Message>
                        {/if}
                      {:else if turn.state === 'failed'}
                        <div
                          class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
                        >
                          <span>{info.member.displayName} の返信に失敗しました。</span>
                          {#if retryable(turn)}
                            <Button
                              variant="secondary"
                              size="sm"
                              class="rounded-full"
                              onclick={() => void retry(turn.turnId)}
                            >
                              <ArchiveRestore
                                class="size-3.5"
                                aria-hidden="true"
                                strokeWidth={1.75}
                              />
                              再試行
                            </Button>
                          {/if}
                        </div>
                      {:else if turn.state === 'cancelled' && retryable(turn)}
                        <div class="flex items-center gap-2 text-sm text-muted-foreground">
                          <span>{info.member.displayName} の返信を停止しました。</span>
                          <Button
                            variant="secondary"
                            size="sm"
                            class="rounded-full"
                            onclick={() => void retry(turn.turnId)}
                          >
                            <ArchiveRestore
                              class="size-3.5"
                              aria-hidden="true"
                              strokeWidth={1.75}
                            />
                            再試行
                          </Button>
                        </div>
                      {/if}
                    {/each}
                  </li>
                {/each}
              </ol>
            {/if}
          </div>
        </div>
        {#if !followingLatest}
          <Button
            variant="secondary"
            size="sm"
            class="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-sm"
            onclick={jumpToLatest}
          >
            最新へ
          </Button>
        {/if}
      </div>

      <div class="shrink-0 border-t bg-background px-4 pt-3 pb-4 sm:px-6">
        {#if archived}
          <p class="py-2 text-center text-sm text-muted-foreground">
            アーカイブ済みのため新しいメッセージは送れません。
          </p>
        {:else}
          {#if replyTarget !== undefined}
            <div class="mb-2 flex items-center gap-2 rounded-lg bg-muted px-3 py-1.5 text-xs">
              <Reply
                class="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden="true"
                strokeWidth={1.75}
              />
              <span class="min-w-0 flex-1 truncate">
                {authorName(replyTarget.messageId)}: {snippet(replyTarget.content)}
              </span>
              <button
                type="button"
                class="rounded-full p-0.5 text-muted-foreground hover:text-foreground"
                aria-label="返信先を解除"
                onclick={() => room.setReplyTarget(workspaceId, undefined)}
              >
                <X class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
              </button>
            </div>
          {/if}
          {#if workspace !== undefined && workspace.members.length > 1 && !pickerOpen}
            <div class="mb-2 flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {#each workspace.members as member (member.agentId)}
                {const info = $derived(agentLook(member.agentId))}
                <button
                  type="button"
                  aria-pressed={mentions.includes(member.agentId)}
                  class={cn(
                    'inline-flex max-w-48 shrink-0 items-center gap-1.5 rounded-full border px-2 py-1 text-xs transition-colors',
                    mentions.includes(member.agentId)
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'bg-background text-muted-foreground hover:bg-accent hover:text-foreground',
                  )}
                  disabled={!memberActive(member.agentId, agents, workspace.members)}
                  onclick={() => toggleMention(member.agentId)}
                >
                  <AgentAvatar {...info.look} size={20} badge={false} />
                  <span class="truncate">{member.displayName}</span>
                </button>
              {/each}
            </div>
          {/if}
          {#if pickerOpen}
            <div class="mb-2 rounded-lg border bg-muted/40 p-3">
              <div class="mb-2 flex items-center justify-between gap-2">
                <p class="text-sm">誰に返信しますか？</p>
                <button
                  type="button"
                  class="rounded-full p-0.5 text-muted-foreground hover:text-foreground"
                  aria-label="宛先選択を閉じる"
                  onclick={() => (pickerOpen = false)}
                >
                  <X class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
                </button>
              </div>
              <div class="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
                {#each activeMembers as member (member.agentId)}
                  {const info = $derived(agentLook(member.agentId))}
                  <Button
                    variant="secondary"
                    size="sm"
                    class="max-w-56 min-w-0 rounded-full"
                    onclick={() => void send(member.agentId)}
                  >
                    <AgentAvatar {...info.look} size={20} badge={false} />
                    <span class="truncate">{member.displayName}</span>
                  </Button>
                {/each}
              </div>
            </div>
          {/if}
          <div class="mx-auto w-full max-w-composer">
            <form
              class="flex items-end gap-1 rounded-3xl border bg-background p-2 shadow-lg transition-colors focus-within:border-input"
              onsubmit={(event) => {
                event.preventDefault()
                void send()
              }}
            >
              <Textarea
                bind:ref={composerBox}
                value={draft}
                rows={1}
                placeholder="メッセージを入力…"
                aria-label="メッセージ"
                class="max-h-32 min-h-8 flex-1 resize-none self-center border-0 bg-transparent px-2 py-1 text-base/6 shadow-none outline-none"
                oninput={(event) => setDraft(event.currentTarget.value)}
                onkeydown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
                    event.preventDefault()
                    void send()
                  }
                }}
              />
              {#if activeTurns.length > 0}
                <Button
                  type="button"
                  variant="secondary"
                  size="icon"
                  class="shrink-0 rounded-full"
                  aria-label="返信を停止"
                  onclick={() => void stopAll()}
                >
                  <Square class="size-4" aria-hidden="true" strokeWidth={1.75} />
                </Button>
              {/if}
              <Button
                type="submit"
                size="icon"
                class="shrink-0 rounded-full"
                aria-label="送信"
                disabled={!canSend}
              >
                <Send class="size-4" aria-hidden="true" strokeWidth={1.75} />
              </Button>
            </form>
          </div>
        {/if}
      </div>
    </div>

    <aside class="hidden w-72 shrink-0 border-s xl:flex xl:flex-col">
      {@render memberPanel()}
    </aside>
  </div>
</div>

<Drawer.Root bind:open={detailsOpen}>
  <Drawer.Content
    side={phone.current ? 'bottom' : 'right'}
    aria-label="メンバーと詳細"
    showCloseButton={false}
    class={cn(phone.current ? 'rounded-t-3xl px-4 pt-2 open:gap-2' : 'w-panel p-0')}
  >
    {#if phone.current}
      <div class="mx-auto h-1 w-9 shrink-0 rounded-full bg-input" aria-hidden="true"></div>
    {/if}
    <div class="flex items-center justify-end px-4 pt-2">
      <Drawer.Close variant="ghost" size="icon-sm" class="rounded-full" aria-label="閉じる">
        <X aria-hidden="true" strokeWidth={1.75} />
      </Drawer.Close>
    </div>
    {@render memberPanel()}
  </Drawer.Content>
</Drawer.Root>

<Dialog.Root bind:open={editOpen}>
  <Dialog.Content>
    <Dialog.Header>
      <Dialog.Title>Workspace を編集</Dialog.Title>
    </Dialog.Header>
    <form
      class="flex flex-col gap-4"
      onsubmit={(event) => {
        event.preventDefault()
        void saveEdit()
      }}
    >
      <Field.Root>
        <Field.Label>名前</Field.Label>
        <Input bind:value={editName} maxlength={100} required />
      </Field.Root>
      <Field.Root>
        <Field.Label>指示（任意）</Field.Label>
        <Textarea bind:value={editInstructions} rows={5} maxlength={8000} class="min-h-24" />
      </Field.Root>
      <Dialog.Footer>
        <Dialog.Close variant="secondary">キャンセル</Dialog.Close>
        <Button type="submit" disabled={saving || editName.trim().length === 0}>保存</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
