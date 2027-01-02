<script lang="ts">
  import { page } from '$app/state'
  import { WORKSPACE_MENTION_LIMIT } from '@kodama/agents/protocol'
  import ArchiveRestore from '@lucide/svelte/icons/archive-restore'
  import ArrowLeft from '@lucide/svelte/icons/arrow-left'
  import AtSign from '@lucide/svelte/icons/at-sign'
  import Check from '@lucide/svelte/icons/check'
  import ClipboardPlus from '@lucide/svelte/icons/clipboard-plus'
  import Info from '@lucide/svelte/icons/info'
  import Reply from '@lucide/svelte/icons/reply'
  import Send from '@lucide/svelte/icons/send'
  import Square from '@lucide/svelte/icons/square'
  import UsersRound from '@lucide/svelte/icons/users-round'
  import X from '@lucide/svelte/icons/x'
  import { MediaQuery, SvelteMap } from 'svelte/reactivity'
  import { AgentAvatar } from '#entities/agent/index.js'
  import { loadStreamdown, Message } from '#entities/message/index.js'
  import { memberActive } from '#entities/workspace/index.js'
  import { useMount, watch } from '#shared/lib/effects/index.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import * as Drawer from '#shared/ui/drawer/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as Popover from '#shared/ui/popover/index.js'
  import * as Tabs from '#shared/ui/tabs/index.js'
  import { Textarea } from '#shared/ui/textarea/index.js'
  import { WorkspaceMembers } from '#widgets/workspace-members-panel/index.js'
  import {
    FilePanel,
    WorkDecision,
    WorkFileLinks,
    WorkPanel,
    WorkStatus,
    WorkspaceFilePreview,
  } from '#widgets/workspace-work-panel/index.js'
  import { WorkspaceComposerState } from '../model/workspace-composer.svelte.js'
  import { createWorkspacePanelsState } from '../model/workspace-panels.svelte.js'
  import { createWorkspacePresentation } from '../model/workspace-presentation.js'
  import { WorkspaceScrollState } from '../model/workspace-scroll.svelte.js'
  import { WorkspaceSettingsState } from '../model/workspace-settings.svelte.js'
  import { WorkspaceTurnActions } from '../model/workspace-turn-actions.svelte.js'
  import WorkspaceMemoryDialog from './WorkspaceMemoryDialog.svelte'
  import type { createWorkspaceRoomState } from '#entities/workspace/index.js'
  import type { AgentSummary } from '@kodama/agents/protocol'
  import type { Snippet } from 'svelte'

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
    new SvelteMap((workspace?.members ?? []).map((member) => [member.agentId, member])),
  )
  const activeTurns = $derived(
    turns.filter((turn) => turn.state === 'pending' || turn.state === 'running'),
  )
  const archived = $derived(workspace?.status === 'archived')
  const composer = new WorkspaceComposerState({
    workspaceId: () => workspaceId,
    room: () => room,
    agents: () => agents,
    refreshAgents: () => refreshAgents,
    activeMembers: () => activeMembers,
    archived: () => archived,
    isDisposed: () => disposed,
    focusComposer: () => composerBox?.focus(),
  })
  const turnActions = new WorkspaceTurnActions({
    workspaceId: () => workspaceId,
    room: () => room,
  })
  const settings = new WorkspaceSettingsState({
    workspaceId: () => workspaceId,
    workspace: () => workspace,
    archived: () => archived,
    agents: () => agents,
    refreshAgents: () => refreshAgents,
    room: () => room,
    onupdated: () => onupdated,
    isDisposed: () => disposed,
    resetRecipients: () => {
      composer.resetRecipients()
    },
  })
  const panels = createWorkspacePanelsState({
    workspaceId: () => workspaceId,
    room: () => room,
    isDisposed: () => disposed,
    focusComposer: (options) => composerBox?.focus(options),
  })
  const scroll = new WorkspaceScrollState({
    workspaceId: () => workspaceId,
    room: () => room,
    workspace: () => workspace,
    targetMessageId: () => page.url.searchParams.get('message') || undefined,
    fileOnly: () => panels.fileOnly,
    isDisposed: () => disposed,
  })
  let memoryOpen = $state(false)

  let disposed = false
  let composerBox: HTMLTextAreaElement | null = $state(null)
  let Streamdown = $state.raw<Awaited<ReturnType<typeof loadStreamdown>>>()
  let loadingFormatting = false
  let formattingFailures = 0
  let formattingRetry: ReturnType<typeof setTimeout> | undefined
  const hasAgentProse = $derived(
    messages.some((message) => message.actor.kind === 'agent') ||
      turns.some((turn) => (turn.partialText?.length ?? 0) > 0),
  )
  async function loadFormatting(): Promise<void> {
    if (loadingFormatting || Streamdown !== undefined) return
    loadingFormatting = true
    try {
      Streamdown = await loadStreamdown()
      formattingFailures = 0
      clearTimeout(formattingRetry)
      formattingRetry = undefined
    } catch {
      formattingFailures += 1
      clearTimeout(formattingRetry)
      if (!disposed) {
        formattingRetry = setTimeout(
          () => {
            formattingRetry = undefined
            if (!disposed && hasAgentProse) void loadFormatting()
          },
          Math.min(30_000, 1_000 * 2 ** Math.min(formattingFailures, 5)),
        )
      }
    } finally {
      loadingFormatting = false
    }
  }
  watch(
    () => (hasAgentProse ? messages.length : undefined),
    (messageCount) => {
      if (messageCount !== undefined) void loadFormatting()
    },
  )
  useMount(() => {
    return () => {
      disposed = true
      clearTimeout(formattingRetry)
    }
  })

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

  const presentation = createWorkspacePresentation({
    agents: () => agents,
    mainAgentId: () => mainAgentId,
    memberMap: () => memberMap,
    messages: () => messages,
    turns: () => turns,
    archived: () => archived,
    activeMembers: () => activeMembers,
  })
  const replyTarget = $derived(room.replyTarget(workspaceId))
  const selectedIds = $derived(room.mentions(workspaceId))
  const recipient = $derived(
    composer.everyone
      ? '全員'
      : selectedIds.length > 1
        ? `${selectedIds.length}人`
        : memberMap.get(selectedIds[0] ?? '')?.displayName,
  )
  const atLimit = $derived(selectedIds.length >= WORKSPACE_MENTION_LIMIT)
  const showRecipients = $derived(
    (workspace?.members.length ?? 0) > 1 ||
      activeMembers.some((member) => member.participation === 'mentioned') ||
      recipient !== undefined ||
      room.lostRecipients(workspaceId).length > 0 ||
      composer.picker === 'send',
  )
  const optionClass =
    'w-full justify-start px-2 text-sm aria-pressed:bg-live-soft aria-pressed:text-live'
  const canSend = $derived(composer.draft.trim().length > 0 && !composer.sending && !archived)
</script>

{#snippet prose(content: string, streaming = false)}
  {#if typeof Streamdown === 'function'}
    <Streamdown {content} {streaming} />
  {:else}
    <p class="whitespace-pre-wrap">{content}</p>
  {/if}
{/snippet}

{#snippet replyButton(message: (typeof messages)[number])}
  <Button
    variant="ghost"
    size="icon-sm"
    class="rounded-full text-muted-foreground opacity-70 group-hover:opacity-100 focus-visible:opacity-100"
    aria-label="このメッセージに返信"
    onclick={() => composer.replyTo(message)}
  >
    <Reply class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
  </Button>
{/snippet}

<div class={cn('flex min-h-0 min-w-0 flex-col bg-background', panels.fileOnly ? 'w-0' : 'flex-1')}>
  <header
    class={cn(
      'shrink-0 items-center gap-2 border-b px-4 py-2 sm:px-6',
      panels.fileOnly ? 'hidden' : 'flex',
    )}
  >
    {#if onback && phone.current && !panels.fileDetailOpen}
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
        {workspace?.name ?? 'ワークスペース'}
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
      class={cn('rounded-full xl:hidden', panels.fileDetailOpen && 'hidden')}
      aria-label="メンバーと詳細"
      aria-haspopup="dialog"
      onclick={() => (panels.detailsOpen = true)}
    >
      <Info aria-hidden="true" strokeWidth={1.75} />
    </Button>
  </header>

  <div class="flex min-h-0 flex-1">
    <div class={cn('min-w-0 flex-1 flex-col', panels.fileOnly ? 'hidden' : 'flex')}>
      <div class="relative flex min-h-0 flex-1 flex-col">
        <div
          role="region"
          aria-label="ワークスペースの会話"
          class={cn(
            'min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-4 py-5 sm:scrollbar-gutter-stable sm:px-6',
            scroll.followingLatest && '[overflow-anchor:none]',
          )}
        >
          <div {@attach scroll.followLatest} class="flex min-h-full flex-col gap-4">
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
                    onclick={() => void scroll.loadEarlierMessages()}
                  >
                    {room.loadingOlder ? '読み込み中…' : '以前のメッセージを読み込む'}
                  </Button>
                </div>
              {/if}
              <ol class="flex flex-col gap-4">
                {#each messages as message (message.messageId)}
                  {const target = $derived(presentation.messageById(message.replyToMessageId))}
                  {const turnItems = $derived(presentation.messageTurns(message.messageId))}
                  <li
                    data-message-id={message.messageId}
                    class={cn(
                      'flex flex-col gap-2',
                      scroll.highlightedMessageId === message.messageId &&
                        'rounded-2xl ring-2 ring-live/60',
                    )}
                  >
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
                          返信先: {presentation.authorName(target.messageId)} —
                          {presentation.snippet(target.content)}
                        </p>
                      {/if}
                      {#if message.actor.kind === 'operator'}
                        {#if message.everyone}
                          <p class="max-w-3/4 truncate text-xs text-muted-foreground">宛先: 全員</p>
                        {:else if message.mentions.length > 0}
                          <p class="max-w-3/4 truncate text-xs text-muted-foreground">
                            宛先: {presentation.mentionNames(message.mentions)}
                          </p>
                        {/if}
                        <div class="flex w-full items-end justify-end gap-1">
                          {@render replyButton(message)}
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            class="rounded-full text-muted-foreground opacity-70 group-hover:opacity-100"
                            aria-label="このメッセージで作業を依頼"
                            title="このメッセージで作業を依頼"
                            disabled={archived}
                            onclick={() => panels.requestWorkFrom(message.messageId)}
                          >
                            <ClipboardPlus class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
                          </Button>
                          <Message role="user" class="ms-0">{message.content}</Message>
                        </div>
                      {:else if message.actor.kind === 'agent'}
                        {const info = $derived(presentation.agentLook(message.actor.agentId))}
                        <div class="flex max-w-full items-end gap-1">
                          <Message
                            role="peer"
                            from={{ ...info.look, name: message.actor.displayName, pose: 'idle' }}
                          >
                            {@render prose(message.content)}
                          </Message>
                          {@render replyButton(message)}
                        </div>
                      {:else}
                        <p
                          class="max-w-full rounded-2xl bg-muted px-3.5 py-2 text-sm wrap-anywhere text-muted-foreground"
                        >
                          {message.content}
                        </p>
                      {/if}
                    </div>
                    {#if message.context}
                      <p
                        class="flex items-center justify-center gap-2 text-xs text-muted-foreground before:w-5 before:border-t after:w-5 after:border-t"
                      >
                        メモを読み込みました
                      </p>
                    {/if}

                    {#each
                      panels.works.filter((work) =>
                        message.actor.kind === 'operator'
                          ? work.sourceMessageId === message.messageId
                          : message.actor.kind === 'agent' &&
                            work.reportMessageId === message.messageId,
                      ) as work (work.workId)
                    }
                      {const info = $derived(presentation.agentLook(work.assigneeAgentId))}
                      <div
                        class={cn(
                          'flex',
                          message.actor.kind === 'operator' ? 'justify-end' : 'justify-start',
                        )}
                      >
                        <button
                          type="button"
                          class="flex w-fit max-w-full min-w-0 items-center gap-2 rounded-full border bg-card px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted"
                          onclick={() => panels.openWorkDetail(work.workId)}
                        >
                          <span class="shrink-0 font-semibold text-foreground">作業</span>
                          <span class="min-w-0 truncate">{work.title}</span>
                          <span class="max-w-[25%] truncate">{info.member.displayName}</span>
                          <WorkStatus status={work.status} />
                        </button>
                      </div>
                    {/each}
                    {#if message.workId !== undefined}
                      <WorkFileLinks
                        {workspaceId}
                        workId={message.workId}
                        epoch={room.workFileEpoch(message.workId)}
                        onselect={panels.openFileFrom}
                      />
                    {/if}
                    {#if room.routingMessageIds.includes(message.messageId)}
                      <div class="flex items-center gap-1.5 text-sm text-muted-foreground">
                        <UsersRound class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
                        <span>宛先を検討中…</span>
                      </div>
                    {/if}

                    {#each turnItems as turn (turn.turnId)}
                      {const info = $derived(presentation.agentLook(turn.agentId))}
                      {#if turn.state === 'running' || turn.state === 'pending'}
                        <div class="flex items-end gap-1">
                          {#if turn.partialText !== undefined && turn.partialText.length > 0}
                            <Message
                              role="peer"
                              from={{ ...info.look, name: info.member.displayName, pose: 'idle' }}
                              streaming
                            >
                              {@render prose(turn.partialText, true)}
                            </Message>
                          {:else if turn.state === 'running'}
                            <Message
                              role="thinking"
                              class="min-w-0 wrap-anywhere text-muted-foreground"
                              typing
                            >
                              {turn.optional
                                ? `${info.member.displayName} が補足を検討中…`
                                : `${info.member.displayName} が返信中…`}
                            </Message>
                          {/if}
                          {#if turn.state === 'running'}
                            {const stopsRound = $derived(
                              activeTurns.some(
                                (other) =>
                                  other.turnId !== turn.turnId &&
                                  other.messageId === turn.messageId &&
                                  other.roundId === turn.roundId &&
                                  (other.slot ?? 0) > (turn.slot ?? 0) &&
                                  other.attempt === 1,
                              ),
                            )}
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              class="rounded-full"
                              aria-label={
                                stopsRound
                                  ? 'このラウンドの返信を停止'
                                  : `${info.member.displayName} の返信を停止`
                              }
                              title={
                                stopsRound
                                  ? 'このラウンドの返信を停止'
                                  : `${info.member.displayName} の返信を停止`
                              }
                              disabled={
                                turnActions.stoppingAll || turnActions.stopping.has(turn.turnId)
                              }
                              onclick={() => void turnActions.stopTurn(turn.turnId)}
                            >
                              <Square class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
                            </Button>
                          {/if}
                        </div>
                      {:else if turn.state === 'failed'}
                        <div
                          class="flex flex-wrap items-center gap-2 text-sm wrap-anywhere text-destructive"
                        >
                          <span>{info.member.displayName} の返信に失敗しました。</span>
                          {#if presentation.retryable(turn)}
                            <Button
                              size="sm"
                              class="rounded-full"
                              disabled={turnActions.retrying.has(turn.turnId)}
                              onclick={() => void turnActions.retry(turn.turnId)}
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
                      {:else if turn.state === 'cancelled' && presentation.retryable(turn)}
                        <div
                          class="flex flex-wrap items-center gap-2 text-sm wrap-anywhere text-muted-foreground"
                        >
                          <span>{info.member.displayName} の返信を停止しました。</span>
                          <Button
                            variant="secondary"
                            size="sm"
                            class="rounded-full"
                            disabled={turnActions.retrying.has(turn.turnId)}
                            onclick={() => void turnActions.retry(turn.turnId)}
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
            {#if
              panels.panel !== 'work' ||
              panels.workDetailOpen ||
              (!panels.desktop.current && !panels.detailsOpen)
            }
              {@render workLoadError()}
            {/if}
            {#each panels.waiting as work (work.workId)}
              <WorkDecision
                {work}
                author={presentation.agentLook(work.assigneeAgentId).member.displayName}
                refresh={() => panels.worksQuery.refresh()}
                open={() => panels.openWorkDetail(work.workId)}
              />
            {/each}
          </div>
        </div>
        {#if !scroll.followingLatest}
          <Button
            variant="secondary"
            size="sm"
            class={cn(
              'absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-sm',
              panels.waiting.length > 0 && 'border-live/40 text-live hover:bg-live-soft',
            )}
            onclick={() => scroll.jumpToLatest()}
          >
            {panels.waiting.length > 0
              ? `確認待ちの作業 ${panels.waiting.length}件を見る`
              : '最新へ'}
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
                {presentation.authorName(replyTarget.messageId)}:
                {presentation.snippet(replyTarget.content)}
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
          <div class="mx-auto w-full max-w-composer">
            <form
              class="flex items-end gap-1 rounded-3xl border bg-background p-2 shadow-lg transition-colors focus-within:border-live"
              onsubmit={(event) => {
                event.preventDefault()
                void composer.send()
              }}
            >
              {#if showRecipients}
                <Popover.Root
                  bind:open={
                    () => composer.picker !== undefined,
                    (open) => (composer.picker = open ? (composer.picker ?? 'select') : undefined)
                  }
                >
                  <Popover.Trigger
                    variant="ghost"
                    disabled={composer.sending}
                    size={recipient ? 'default' : 'icon'}
                    aria-label={recipient ? `宛先を変更: ${recipient}` : '宛先を選択'}
                    class={cn(
                      'self-start rounded-full',
                      recipient
                        ? 'max-w-1/3 bg-live-soft px-2.5 text-sm text-live hover:bg-live-soft'
                        : 'text-muted-foreground',
                    )}
                  >
                    {#if recipient}
                      <span class="truncate">@{recipient}</span>
                    {:else}
                      <AtSign aria-hidden="true" strokeWidth={1.75} />
                    {/if}
                  </Popover.Trigger>
                  <Popover.Content class="w-60" role="group" aria-label="宛先">
                    <div
                      class="flex items-center justify-between ps-2 text-xs text-muted-foreground"
                    >
                      {#if composer.picker === 'send'}
                        <p class="py-1.5">誰に送信しますか？</p>
                      {:else}
                        宛先を選択
                        <Button
                          variant="ghost"
                          size="sm"
                          class="text-live"
                          onclick={() => void composer.finishPicking()}
                        >
                          完了
                        </Button>
                      {/if}
                    </div>
                    {#if composer.picker !== 'send' && activeMembers.length > 1}
                      <Button
                        variant="ghost"
                        class={optionClass}
                        aria-pressed={composer.everyone}
                        onclick={() => composer.toggleEveryone()}
                        disabled={composer.sending}
                      >
                        <UsersRound class="size-5" aria-hidden="true" strokeWidth={1.75} />
                        全員
                        {#if composer.everyone}<Check class="ms-auto" aria-hidden="true" />{/if}
                      </Button>
                      <hr class="mx-2 my-1" />
                    {/if}
                    <div class="max-h-[min(16rem,40dvh)] overflow-y-auto overscroll-contain">
                      {#each activeMembers as member, index (member.agentId)}
                        {const selected = $derived(selectedIds.includes(member.agentId))}
                        <Button
                          variant="ghost"
                          class={optionClass}
                          data-autofocus={index === 0 ? '' : undefined}
                          aria-pressed={composer.picker === 'send' ? undefined : selected}
                          disabled={
                            composer.sending || (composer.picker !== 'send' && atLimit && !selected)
                          }
                          onclick={() => composer.chooseRecipient(member.agentId)}
                        >
                          <AgentAvatar
                            {...presentation.memberLook(member)}
                            size={20}
                            badge={false}
                          />
                          <span class="truncate">{member.displayName}</span>
                          {#if composer.picker === 'send'}
                            <span class="shrink-0 text-xs text-muted-foreground">に送信</span>
                          {:else if selected}
                            <Check class="ms-auto" aria-hidden="true" />
                          {/if}
                        </Button>
                      {:else}
                        <p class="px-2 py-1.5 text-sm">現在送信できるメンバーがいません。</p>
                      {/each}
                    </div>
                    {#if atLimit && composer.picker !== 'send'}
                      <p role="status" class="px-2 py-1.5 text-xs/5 text-muted-foreground">
                        選択できる宛先は最大{
                          WORKSPACE_MENTION_LIMIT
                        }人です。外すと別のメンバーを選べます。
                      </p>
                    {/if}
                  </Popover.Content>
                </Popover.Root>
              {/if}
              <Textarea
                bind:ref={composerBox}
                value={composer.draft}
                rows={1}
                placeholder="メッセージを入力…"
                aria-label="メッセージ"
                class="max-h-32 min-h-8 flex-1 resize-none self-center overscroll-y-contain border-0 bg-transparent px-2 py-1 text-base/6 shadow-none outline-none"
                oninput={(event) => composer.setDraft(event.currentTarget.value)}
                onkeydown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
                    event.preventDefault()
                    void composer.send()
                  }
                }}
              />
              {#if activeTurns.length > 0 || room.routingMessageIds.length > 0}
                <Button
                  type="button"
                  variant="secondary"
                  size="icon"
                  class="shrink-0 rounded-full"
                  aria-label="返信を停止"
                  disabled={turnActions.stoppingAll || turnActions.stopping.size > 0}
                  onclick={() => void turnActions.stopAll()}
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

    <WorkPanel
      selectedFile={panels.fileDetailOpen ? panels.selectedFile : undefined}
      files={panels.files}
      bind:startFiles={panels.startFiles}
      onscheduled={() => {
        panels.panel = 'work'
        panels.detailsOpen = !panels.desktop.current
      }}
      onselectfile={panels.openFileFrom}
      {workspaceId}
      {room}
      {agents}
      works={panels.works}
      onworksrefresh={() => panels.worksQuery.refresh()}
      actionRequests={panels.workRequests}
      listReady={panels.worksQuery.current !== undefined}
      ondetailback={() => {
        if (!panels.desktop.current) panels.detailsOpen = false
      }}
      bind:startRequest={panels.startRequest}
      layout={details}
    />
  </div>
</div>

{#if panels.selectedFileId !== undefined}
  {#key panels.selectedFileId}
    <WorkspaceFilePreview
      {workspaceId}
      file={panels.selectedFile}
      active={panels.fileDetailOpen}
      narrow={panels.narrowViewer.current}
      bind:expanded={panels.expandedFile}
      failed={panels.selectedFileQuery?.error !== undefined}
      disabled={workspace?.status !== 'active'}
      onclose={panels.closeFile}
      onretry={() => void panels.selectedFileQuery?.refresh().catch(() => undefined)}
      onrequest={panels.requestWorkForFile}
    />
  {/key}
{/if}

{#snippet workLoadError()}
  {#if panels.worksQuery.error && panels.worksQuery.current === undefined}
    <div class="flex items-center gap-2 text-sm" role="alert">
      作業と確認待ちの項目を読み込めませんでした
      <Button
        size="sm"
        variant="secondary"
        onclick={() => void panels.worksQuery.refresh().catch(() => undefined)}
      >
        再読み込み
      </Button>
    </div>
  {/if}
{/snippet}

{#snippet details(content: Snippet, requesting: boolean)}
  <Drawer.Panel
    bind:open={
      () => panels.detailsOpen || settings.editOpen || memoryOpen || requesting,
      panels.setDetailsOpen
    }
    label="メンバーと詳細"
  >
    {#snippet children(_, close)}
      {#if workspace}
        <WorkspaceMembers
          {workspace}
          {agents}
          {mainAgentId}
          saving={settings.saving}
          {close}
          pendingWorkCount={panels.waiting.length}
          onedit={() => settings.openEdit()}
          onmemory={() => (memoryOpen = true)}
          onarchive={() => void settings.toggleArchive()}
          onadd={(id) => void settings.addMember(id)}
          onremove={(id) => settings.removeMember(id)}
          onparticipation={(id, participation) =>
            void settings.saveParticipation(id, participation)
          }
          bind:tab={() => (requesting ? 'work' : panels.panel), panels.changePanel}
        >
          <Tabs.Content value="files">
            <FilePanel
              {workspaceId}
              files={panels.files}
              {agents}
              members={workspace.members}
              listState={
                panels.filesQuery.error !== undefined
                  ? 'failed'
                  : panels.filesQuery.current === undefined
                    ? 'loading'
                    : 'ready'
              }
              onrefresh={() => panels.filesQuery.refresh()}
              onselect={panels.openFileFrom}
              hasMore={panels.filesPage.length >= 50}
              onloadmore={panels.loadMoreFiles}
              disabled={workspace.status !== 'active'}
            />
          </Tabs.Content>
          <Tabs.Content value="work" bind:ref={panels.workPanel}>
            {#if !panels.workDetailOpen}{@render workLoadError()}{/if}
            {@render content()}
          </Tabs.Content>
        </WorkspaceMembers>
        <WorkspaceMemoryDialog
          {workspaceId}
          {agents}
          members={workspace.members}
          {archived}
          bind:open={memoryOpen}
        />
        {@render editDialog()}
      {/if}
    {/snippet}
  </Drawer.Panel>
{/snippet}

{#snippet editDialog()}
  <Dialog.Root bind:open={settings.editOpen}>
    <Dialog.Content>
      <Dialog.Header>
        <Dialog.Title>ワークスペースを編集</Dialog.Title>
      </Dialog.Header>
      <form
        class="flex flex-col gap-4"
        onsubmit={(event) => {
          event.preventDefault()
          void settings.saveEdit()
        }}
      >
        <Field.Root>
          <Field.Label>名前</Field.Label>
          <Input bind:value={settings.editName} maxlength={100} required />
        </Field.Root>
        <Field.Root>
          <Field.Label>指示（任意）</Field.Label>
          <Textarea
            bind:value={settings.editInstructions}
            rows={5}
            maxlength={8000}
            class="min-h-24"
          />
        </Field.Root>
        <Dialog.Footer>
          <Dialog.Close variant="secondary">キャンセル</Dialog.Close>
          <Button type="submit" disabled={settings.saving || settings.editName.trim().length === 0}>
            保存
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>
{/snippet}
