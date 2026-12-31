<script module lang="ts">
  const FIRST_ITEMS = 30
  const BACKFILL_ITEMS = 10

  export type EarlierMessages = {
    live: AgentLive
    loading: boolean
    error?: unknown
    onretry: () => void
    onmore?: (() => void) | undefined
  }
</script>

<script lang="ts">
  import CalendarClock from '@lucide/svelte/icons/calendar-clock'
  import CircleAlert from '@lucide/svelte/icons/circle-alert'
  import Download from '@lucide/svelte/icons/download'
  import Inbox from '@lucide/svelte/icons/inbox'
  import Paperclip from '@lucide/svelte/icons/paperclip'
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw'
  import Square from '@lucide/svelte/icons/square'
  import Undo2 from '@lucide/svelte/icons/undo-2'
  import { flushSync } from 'svelte'
  import { DEDICATED_IDENTITY } from '#entities/agent/index.js'
  import {
    loadStreamdown,
    Message,
    ProseTree,
    ToolCall,
    ToolRun,
    UserText,
    type PeerSender,
  } from '#entities/message/index.js'
  import {
    ArtifactDialog,
    type LoadArtifact,
    type PreviewOffice,
  } from '#features/preview-artifact/index.js'
  import {
    ApprovalRequest,
    bulkApprovable,
    bulkDecision,
    ChoiceRequest,
    type CreationChoice,
  } from '#features/resolve-tool-call/index.js'
  import { formatFailureCause, formatFailureReason, isModelFailure } from '#shared/api/failure.js'
  import { announce } from '#shared/lib/announce.js'
  import { watch } from '#shared/lib/effects/index.js'
  import { joinFacts } from '#shared/lib/facts.js'
  import { formatToolDisplayName, type McpToolDisplayMap } from '#shared/lib/mcp.js'
  import { reconciled } from '#shared/lib/reconciled.svelte.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button, buttonVariants, CopyButton } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import { undoableChange } from '../model/agent-change.js'
  import { resolveTarget } from '../model/agent-reference.js'
  import { createdFiles, type ToolFile } from '../model/builtin-result.js'
  import {
    cancelledReservations,
    type CancelledReservation,
  } from '../model/cancelled-reservation.js'
  import { deletedFiles, type DeletedFile } from '../model/deleted-files.js'
  import { foldToolRuns, toolRunView } from '../model/tool-runs.js'
  import { toolView } from '../model/tool-view.js'
  import {
    approvalEntryKey,
    approvalSlots,
    type ApprovalDecision,
    assistantReplyKeys,
    isSuperseded,
    replacedFiles,
    replyAnnouncement,
    resultObject,
    unansweredInput,
    untoldFailure,
    withoutSupersededAttempts,
    transcriptView,
    withEarlier,
    COMPACTING_WORDS,
    workingCue,
    type AgentLive,
    type TurnItem,
  } from '../model/transcript.js'
  import ConversationLoading from './ConversationLoading.svelte'
  import CredentialsLink from './CredentialsLink.svelte'
  import FileLink from './FileLink.svelte'
  import SendingNote from './SendingNote.svelte'
  import type { AgentChange } from '#features/manage-agent/index.js'
  import type { SidebarAgent } from '#widgets/agent-sidebar/index.js'
  import type { OpeningTranscript } from '../model/opening.js'
  import type {
    AgentSummary,
    ArtifactAvailability,
    DeferredCallView,
    ResolveDeferredCallRequest,
    ScheduledTaskView,
  } from '@kodama/agents/protocol'
  import type { Snippet } from 'svelte'
  import type { Attachment } from 'svelte/attachments'

  let {
    live: current,
    settled = true,
    onreload,
    prose: parsed = {},
    earlier,
    agents,
    agentId = '',
    handoffs,
    loadArtifact,
    previewOffice,
    approvals = [],
    decisions = [],
    mcpTools,
    optimistic = [],
    readOnly = false,
    onresolve,
    onretry,
    onchoosemodel,
    onopenagent,
    summaries = [],
    onundo,
    files = {},
    onrestore,
    reservations,
    onreserve,
    starters = [],
    onstart,
  }: {
    live: AgentLive
    settled?: boolean
    onreload?: () => void
    prose?: OpeningTranscript['prose'] | undefined
    earlier?: EarlierMessages | undefined
    agents: readonly SidebarAgent[]
    agentId?: string
    handoffs?: Snippet<[requestId: string]>
    loadArtifact?: LoadArtifact
    previewOffice?: PreviewOffice
    approvals?: readonly DeferredCallView[]
    decisions?: readonly ApprovalDecision[]
    mcpTools?: McpToolDisplayMap
    optimistic?: readonly {
      requestId: string
      text: string
      attachments?: { filename: string }[]
      uploaded?: number | undefined
    }[]
    readOnly?: boolean
    onresolve?: (request: ResolveDeferredCallRequest) => void | Promise<void>
    onchoosemodel?: () => void
    onretry?: (message: Extract<TurnItem, { kind: 'user' }>) => void
    onopenagent?: (agentId: string) => void
    summaries?: readonly AgentSummary[]
    onundo?: (change: AgentChange) => Promise<void>
    files?: Readonly<Record<string, ArtifactAvailability>>
    onrestore?: (file: Required<DeletedFile>) => Promise<void>
    reservations?: readonly ScheduledTaskView[] | undefined
    onreserve?: ((reservation: CancelledReservation) => Promise<void>) | undefined
    starters?: readonly string[]
    onstart?: (text: string) => void
  } = $props()

  const id = $props.id()
  const live = $derived(withEarlier(current, earlier?.live))
  let resolvingAll = $state(false)
  let creations = $state.raw<Record<string, CreationChoice>>({})
  const bulk = $derived(bulkApprovable(approvals))

  async function resolveAll(decision: 'approve' | 'deny'): Promise<void> {
    if (resolvingAll || readOnly) return
    resolvingAll = true
    const target = agentId
    try {
      for (const call of bulk) {
        if (agentId !== target) return
        await onresolve?.(bulkDecision(call, decision, creations[call.approvalId]))
      }
    } finally {
      resolvingAll = false
    }
  }

  function createdAgent(item: Extract<TurnItem, { kind: 'tool' }>): SidebarAgent | undefined {
    if (item.name !== 'create_agent' || !onopenagent) return undefined
    const progress = live.tools[item.key]
    if (progress?.state !== 'done') return undefined
    const created = resultObject(progress.result)?.agentId
    return agents.find((agent) => agent.agentId === created)
  }

  let undoing = $state(false)

  function changeOf(item: Extract<TurnItem, { kind: 'tool' }>): AgentChange | undefined {
    if (item.name !== 'update_agent_config' || !onundo) return undefined
    const progress = live.tools[item.key]
    if (progress?.state !== 'done') return undefined
    return undoableChange(resultObject(progress.result), summaries)
  }

  async function undo(putBack: () => Promise<void> | undefined): Promise<void> {
    if (undoing) return
    undoing = true
    try {
      await putBack()
    } finally {
      undoing = false
    }
  }

  const replaced = $derived(replacedFiles(live))
  const deletions = $derived(deletedFiles(live))
  const cancellations = $derived(
    onreserve && reservations ? cancelledReservations(live, reservations, Date.now()) : undefined,
  )
  const deleted = $derived(
    new Set(
      [...deletions.values()]
        .map(({ artifactId }) => artifactId)
        .filter((artifactId) => files[artifactId] !== 'available'),
    ),
  )
  const kept = <T extends ToolFile>(shown: readonly T[] = []) =>
    shown.filter(({ artifactId }) => !deleted.has(artifactId))
  const latestOf = <T extends ToolFile>(shown: readonly T[] = []) =>
    kept(shown).filter(({ artifactId }) => !replaced.has(artifactId))

  type ToolItem = Extract<TurnItem, { kind: 'tool' }>
  type ToolInputs = [
    progress: AgentLive['tools'][string] | undefined,
    running: boolean,
    agents: readonly SidebarAgent[],
    mcpTools: McpToolDisplayMap | undefined,
  ]
  type ToolRow = {
    view: ReturnType<typeof toolView>
    files: ReturnType<typeof createdFiles>
  }
  const rows = new WeakMap<ToolItem, ToolRow & { inputs: ToolInputs }>()

  function titleOf(name: string, args: Record<string, unknown>): string {
    return name === 'delete_artifact' && args.action === 'restore'
      ? 'ファイルの復元'
      : formatToolDisplayName(name, mcpTools)
  }

  function rowOf(item: ToolItem, progress: ToolInputs[0]): ToolRow {
    const settled = progress?.state === 'done' || progress?.state === 'error'
    const inputs: ToolInputs = [progress, !settled && live.running, agents, mcpTools]
    const known = rows.get(item)
    if (known && inputs.every((input, index) => input === known.inputs[index])) return known
    const row = {
      inputs,
      view: toolView(item, ...inputs),
      files:
        progress?.state === 'done' && !progress.artifacts?.length
          ? createdFiles(item.name, item.args, progress.result)
          : [],
    }
    rows.set(item, row)
    return row
  }

  function isQuiet(item: ToolItem): boolean {
    const progress = live.tools[item.key]
    return (
      !approvalRows.slots.has(item.key) &&
      latestOf(progress?.artifacts).length === 0 &&
      latestOf(rowOf(item, progress).files).length === 0 &&
      !createdAgent(item)
    )
  }

  function runView(items: readonly TurnItem[]) {
    return toolRunView(
      items.flatMap((item) =>
        item.kind === 'tool'
          ? [
              {
                name: titleOf(item.name, item.args),
                view: rowOf(item, live.tools[item.key]).view,
              },
            ]
          : [],
      ),
    )
  }

  const approvalRows = $derived(approvalSlots(live, approvals, decisions))
  const awaitingEcho = $derived(optimistic.length > 0)
  const unanswered = $derived(awaitingEcho ? undefined : unansweredInput(live))
  const untold = $derived(awaitingEcho ? undefined : untoldFailure(live))
  const lastFailure = $derived.by(() => {
    const last = live.items.at(-1)
    return untold ?? (last?.kind === 'failed' ? last.detail : undefined)
  })
  const stopped = $derived(
    live.outcome?.status === 'unanswered' && live.outcome.reason === 'aborted',
  )
  const cue = $derived(workingCue(live, awaitingEcho))
  const items = $derived(transcriptView(live).items)
  const shown = $derived(
    withoutSupersededAttempts(items.filter((item) => !approvalRows.hidden.has(item.key))),
  )
  const excess = $derived(Math.max(0, shown.length - FIRST_ITEMS))
  const backlogOf = (count: number) => ({ count, agentId, first: shown[count]?.key })
  const backlog = reconciled(
    () => (live.loaded ? { shown, excess } : undefined),
    (next, kept: ReturnType<typeof backlogOf> | undefined) => {
      const start =
        kept?.agentId === agentId ? next.shown.findIndex((item) => item.key === kept.first) : -1
      return backlogOf(start < 0 ? next.excess : Math.min(start, next.excess))
    },
  )
  const older = $derived(Math.min(backlog.current?.count ?? Infinity, excess))
  const entries = $derived(foldToolRuns(shown.slice(older), isQuiet))
  let root: HTMLDivElement | undefined
  const loadsMore = $derived(earlier?.onmore !== undefined || earlier?.loading === true)

  function whenNear(more: (() => void) | undefined): Attachment<HTMLElement> | undefined {
    if (!more) return undefined
    return (element) => {
      const observer = new IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return
          observer.disconnect()
          more()
        },
        { scrollMargin: '100%' },
      )
      observer.observe(element)
      return () => observer.disconnect()
    }
  }

  function readingAnchor(scroller: Element): Element | undefined {
    const { top, bottom } = scroller.getBoundingClientRect()
    const entries = [...(root?.querySelectorAll('[data-entry-key]') ?? [])]
    const starts = (entry: Element) => entry.getBoundingClientRect().top
    return (
      entries.find((entry) => starts(entry) >= top && starts(entry) < bottom) ??
      entries.findLast((entry) => starts(entry) < top) ??
      root?.lastElementChild ??
      undefined
    )
  }

  function holdPosition(change: () => void): void {
    const scroller = root?.closest<HTMLElement>('[role="region"]')
    const anchor = scroller && readingAnchor(scroller)
    const top = anchor?.getBoundingClientRect().top ?? 0
    // Browsers that anchor the scroll position would otherwise move it a second time.
    if (scroller) scroller.style.overflowAnchor = 'none'
    change()
    flushSync()
    if (anchor && scroller) scroller.scrollTop += anchor.getBoundingClientRect().top - top
    if (scroller) scroller.style.overflowAnchor = ''
  }

  function renderOlder(count: number): void {
    holdPosition(() => {
      backlog.current = backlogOf(Math.max(0, older - count))
    })
  }

  export function renderAll(): void {
    if (older > 0) renderOlder(Infinity)
  }

  const fresh = $derived(
    live.loaded &&
      !live.running &&
      !readOnly &&
      starters.length > 0 &&
      items.every((item) => item.kind === 'assistant' && item.plain) &&
      optimistic.length === 0 &&
      approvalRows.remaining.length === 0,
  )
  const replyMark = $derived(live.loaded ? assistantReplyKeys(transcriptView(current).items) : '')

  const hasProse = $derived(
    live.draft?.some((block) => block?.type === 'text' && block.text) ||
      items.some((item) => item.kind === 'assistant' || item.kind === 'peer'),
  )
  const hasPlainProse = $derived(
    live.draft?.some((block) => block?.type === 'text' && block.text) ||
      items.some(
        (item) => (item.kind === 'assistant' || item.kind === 'peer') && !(item.key in parsed),
      ),
  )
  let Streamdown = $state.raw<Awaited<ReturnType<typeof loadStreamdown>> | 'failed'>()
  let loadingFormatting = false
  let formattingFailures = $state(0)

  async function loadFormatting(): Promise<void> {
    if (loadingFormatting) return
    loadingFormatting = true
    try {
      const component = await loadStreamdown()
      const scroller = root?.closest('[role="region"]')
      const atLatest =
        !scroller || scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 1
      const apply = () => {
        Streamdown = component
      }
      if (atLatest) apply()
      else holdPosition(apply)
    } catch {
      formattingFailures++
      Streamdown = 'failed'
    } finally {
      loadingFormatting = false
    }
  }

  watch(
    () => Streamdown === undefined && (hasProse || !live.loaded),
    (needed) => {
      if (needed) void loadFormatting()
    },
  )

  const formatted = $derived(
    !hasProse || typeof Streamdown === 'function' || Streamdown === 'failed',
  )
  watch(
    () => (live.loaded ? { count: older, formatted } : undefined),
    (next) => {
      if (!next) return
      if (next.count === 0 || !next.formatted) return
      if (typeof requestIdleCallback === 'function') {
        const idle = requestIdleCallback(() => renderOlder(BACKFILL_ITEMS), { timeout: 500 })
        return () => cancelIdleCallback(idle)
      }
      const timer = setTimeout(() => renderOlder(BACKFILL_ITEMS), 50)
      return () => clearTimeout(timer)
    },
  )

  let seenAgent = ''
  let seenMark = ''
  watch(
    () => (live.loaded && settled ? { id: agentId, mark: replyMark } : undefined),
    (next) => {
      if (!next) return
      if (seenAgent !== next.id) {
        seenAgent = next.id
        seenMark = next.mark
        return
      }
      if (next.mark === seenMark) return
      const previous = new Set(seenMark.split('\n'))
      seenMark = next.mark
      for (const item of items) {
        if (item.kind !== 'assistant' || previous.has(item.key)) continue
        announce(replyAnnouncement(item.text))
      }
    },
  )

  function endsReply(index: number): boolean {
    const next = entries[index + 1]
    if (next === undefined) return !live.running
    return starts(next)
  }

  const starts = (item: (typeof entries)[number]) =>
    item.kind === 'user' || item.kind === 'peer' || item.kind === 'scheduled'

  function answeredRequest(index: number): string | undefined {
    if (!endsReply(index)) return undefined
    const start =
      entries.slice(0, index + 1).findLast(starts) ?? shown.slice(0, older).findLast(starts)
    return start?.kind === 'user' ? start.requestId : undefined
  }

  function lastLine(text: string): string {
    return (
      text
        .trim()
        .split('\n')
        .filter((line) => line.trim())
        .at(-1) ?? ''
    )
  }

  function senderOf(item: Extract<TurnItem, { kind: 'peer' }>): PeerSender {
    const row = agents.find((agent) => agent.agentId === item.senderAgentId)
    const { color, plumage, accessory } = row?.avatar ?? DEDICATED_IDENTITY
    return {
      name: row?.displayName ?? '不明なエージェント',
      color,
      plumage,
      accessory,
      pose: 'idle',
    }
  }

  const clock = (at: number) => {
    const date = new Date(at)
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  }

  const SOURCE_WORDS: Record<string, string> = {
    webhook: 'Webhook',
    schedule: '予約',
    peer: '他のエージェント',
    mcp: 'MCP',
  }
</script>

{#snippet userContent(item: {
  text: string
  attachments?: { artifactId?: string; filename: string }[]
})}
  <UserText text={item.text} />{#each item.attachments ?? [] as file (file)}
    {#if file.artifactId && agentId}
      <FileLink
        {agentId}
        file={{ artifactId: file.artifactId, filename: file.filename }}
        class="flex items-center gap-1.5 text-sm underline-offset-4 hover:underline pointer-coarse:min-h-11"
      >
        <Paperclip class="size-4 shrink-0" aria-hidden="true" />{file.filename}
      </FileLink>
    {:else}
      <span class="flex items-center gap-1.5 text-sm">
        <Paperclip class="size-4 shrink-0" aria-hidden="true" />{file.filename}
      </span>
    {/if}
  {/each}
{/snippet}

{#snippet downloads(files: readonly ToolFile[])}
  {#each agentId ? files : [] as file (file.artifactId)}
    <FileLink
      {agentId}
      {file}
      class={cn(
        buttonVariants({ variant: 'secondary', size: 'sm' }),
        'max-w-full gap-1.5 self-start sm:max-w-message',
      )}
    >
      <Download class="size-3.5 shrink-0" aria-hidden="true" strokeWidth={1.75} />
      <span class="truncate">{file.filename}</span>
    </FileLink>
  {/each}
{/snippet}

{#snippet putBack(kind: string, name: string, action: () => Promise<void> | undefined)}
  <Button
    size="sm"
    variant="secondary"
    class="self-start"
    aria-label={`「${name}」の${kind}を元に戻す`}
    disabled={undoing}
    onclick={() => void undo(action)}
  >
    <Undo2 aria-hidden="true" />
    {kind}を元に戻す
  </Button>
{/snippet}

{#snippet request(call: DeferredCallView)}
  <div data-entry-key={approvalEntryKey(call)} class="flex min-w-0 flex-col gap-3 rounded-xl">
    {#if call.prompt}
      <Message role="assistant"><p class="whitespace-pre-wrap">{call.prompt.question}</p></Message>
      {#key call.approvalId}
        <ChoiceRequest prompt={call.prompt} approvalId={call.approvalId} {readOnly} {onresolve} />
      {/key}
    {:else}
      <ApprovalRequest
        {call}
        {mcpTools}
        toolLabel={formatToolDisplayName(call.toolName, mcpTools)}
        recipientName={resolveTarget(agents, call.targetAgentId)?.displayName}
        {readOnly}
        several={approvals.length > 1}
        bind:chosen={
          () => creations[call.approvalId] ?? {},
          (chosen) => (creations = { ...creations, [call.approvalId]: chosen })
        }
        onresolve={(decision, options) => {
          return onresolve?.({ approvalId: call.approvalId, decision, ...options })
        }}
      />
    {/if}
  </div>
{/snippet}

{#snippet prose(content: string, streaming = false, key?: string)}
  {const trees = $derived(key === undefined ? undefined : parsed[key])}
  {#if trees}
    {#each trees as tree, index (index)}
      <ProseTree {tree} />
    {/each}
  {:else if typeof Streamdown === 'function'}
    <Streamdown {content} {streaming} />
  {:else}
    <p class="whitespace-pre-wrap">{content}</p>
  {/if}
{/snippet}

{#snippet failure(detail: string)}
  <Callout.Root variant="destructive" class="max-w-message">
    <CircleAlert aria-hidden="true" />
    <Callout.Title>応答できませんでした</Callout.Title>
    <Callout.Description>{formatFailureReason(detail)}</Callout.Description>
  </Callout.Root>
{/snippet}

{#snippet entry(item: (typeof shown)[number])}
  {#if item.kind === 'user'}
    <Message role="user" entryKey={item.key}>{@render userContent(item)}</Message>
  {:else if item.kind === 'peer'}
    <Message role="peer" entryKey={item.key} from={senderOf(item)}>
      {@render prose(item.text, false, item.key)}
    </Message>
  {:else if item.kind === 'scheduled'}
    <p
      data-entry-key={item.key}
      class="flex items-center justify-center gap-1.5 rounded-lg text-xs text-muted-foreground"
    >
      <CalendarClock class="size-3.5" strokeWidth={1.75} aria-hidden="true" />
      予約で起動
      <time datetime={new Date(item.nominalAt).toISOString()}>{clock(item.nominalAt)}</time>
    </p>
  {:else if item.kind === 'event'}
    {#if item.source !== 'approval'}
      <p class="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
        <Inbox class="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        {SOURCE_WORDS[item.source] ?? '外部サービス'} から {item.count} 件
      </p>
    {/if}
  {:else if item.kind === 'thinking'}
    <Message role="thinking" typing={cue === 'typing' && item.key === live.items.at(-1)?.key}>
      {lastLine(item.text)}
    </Message>
  {:else if item.kind === 'assistant'}
    <Message role="assistant" entryKey={item.key}>
      {#if item.plain}
        <p class="whitespace-pre-wrap">{item.text}</p>
      {:else}
        {@render prose(item.text, false, item.key)}
      {/if}
    </Message>
    {@render downloads(kept(item.files))}
  {:else if item.kind === 'attempt-error' && live.retrying && item.key === live.items.at(-1)?.key}
    {const cause = $derived(formatFailureCause(item.detail))}
    <Callout.Root role="status" variant="neutral" class="max-w-message">
      <RotateCcw aria-hidden="true" />
      <Callout.Title>自動でやり直しています</Callout.Title>
      {#if cause}<Callout.Description>{cause}</Callout.Description>{/if}
    </Callout.Root>
  {:else if item.kind === 'failed'}
    {@render failure(item.detail)}
  {:else if item.kind === 'attempt-error'}
    <Callout.Root variant="neutral" class="max-w-message">
      <CircleAlert aria-hidden="true" />
      <Callout.Title>返答の途中で止まりました</Callout.Title>
      {#if item.detail}
        <Callout.Description>
          {formatFailureReason(item.detail)}
        </Callout.Description>
      {/if}
    </Callout.Root>
  {:else}
    {const progress = $derived(live.tools[item.key])}
    {const toolName = $derived(titleOf(item.name, item.args))}
    {const slot = $derived(approvalRows.slots.get(item.key))}
    {#if typeof slot === 'string'}
      {const report = $derived(approvalRows.reports.get(item.key))}
      {#if report}
        <Message role="assistant"><p class="whitespace-pre-wrap">{report}</p></Message>
      {/if}
      <p role="status" class="text-sm text-muted-foreground">
        {report ? slot : joinFacts([toolName, slot])}
      </p>
    {:else if slot}
      {@render request(slot)}
    {:else}
      {const row = $derived(rowOf(item, progress))}
      {const cards = $derived(agentId && loadArtifact ? latestOf(progress?.artifacts) : [])}
      {#if item.name !== 'create_artifact' || cards.length === 0}
        <ToolCall class="w-full max-w-message" name={toolName} {...row.view} />
      {/if}
      {#if loadArtifact}
        {#each cards as file (file.artifactId)}
          <ArtifactDialog {file} {agentId} load={loadArtifact} {previewOffice} />
        {/each}
      {/if}
      {@render downloads(latestOf(row.files))}
      {const created = $derived(createdAgent(item))}
      {#if created}
        <Button
          size="sm"
          variant="secondary"
          class="max-w-full gap-0 self-start"
          onclick={() => onopenagent?.(created.agentId)}
        >
          <span class="truncate">{created.displayName}</span>
          <span class="shrink-0">と話す</span>
        </Button>
      {/if}
      {const change = $derived(changeOf(item))}
      {#if change}
        {@render putBack('変更', row.view.summary, () => onundo?.(change))}
      {/if}
      {const discarded = $derived(onrestore ? deletions.get(item.key) : undefined)}
      {const filename = $derived(discarded?.filename)}
      {#if discarded && filename && files[discarded.artifactId] === 'deleted'}
        {@render putBack('ファイル', filename, () => onrestore?.({ ...discarded, filename }))}
      {/if}
      {const cancelled = $derived(cancellations?.get(item.key))}
      {#if cancelled}
        {@render putBack('予約', cancelled.title, () => onreserve?.(cancelled))}
      {/if}
    {/if}
  {/if}
{/snippet}

<div
  bind:this={root}
  data-slot="transcript"
  data-loaded={live.loaded && settled}
  class={cn(
    'flex flex-col gap-3 **:data-entry-key:scroll-my-1 **:data-entry-key:focus:ring-2 **:data-entry-key:focus:ring-ring **:data-entry-key:focus:ring-offset-2 **:data-entry-key:focus:ring-offset-background',
  )}
>
  {#if !live.loaded}
    <ConversationLoading onretry={onreload} />
  {/if}
  {#if older === 0 && earlier?.error}
    <div role="alert" class="flex flex-col items-center gap-2 text-center text-sm">
      <p class="text-muted-foreground">
        以前の会話を読み込めませんでした。{formatFailureReason(earlier.error)}
      </p>
      <Button variant="secondary" size="sm" disabled={earlier.loading} onclick={earlier.onretry}>
        再読み込み
      </Button>
    </div>
  {:else if older === 0 && loadsMore}
    <p
      class="self-center py-1.5 text-sm text-muted-foreground"
      {@attach whenNear(earlier?.loading ? undefined : earlier?.onmore)}
    >
      以前の会話を読み込んでいます
    </p>
  {/if}
  {#each entries as item, index (item.key)}
    {#if item.kind === 'run'}
      <ToolRun class="w-full max-w-message" {...runView(item.items)}>
        {#each item.items as step (step.key)}{@render entry(step)}{/each}
      </ToolRun>
    {:else}
      {@render entry(item)}
      {#if item.kind === 'assistant' && endsReply(index)}
        <CopyButton compact markdown={item.text} what="返信" class="-mt-2 self-start" />
      {/if}
    {/if}
    {const answered = $derived(answeredRequest(index))}
    {#if answered}{@render handoffs?.(answered)}{/if}
  {/each}
  {#if fresh}
    <section aria-labelledby={`${id}-starters`} class="flex flex-col items-start gap-2 pb-2">
      <h2 id={`${id}-starters`} class="text-sm text-muted-foreground">
        たとえば、こんなことから始められます
      </h2>
      {#each starters as text (text)}
        <Button
          variant="secondary"
          class="rounded-2xl py-2 text-start font-normal"
          onclick={() => onstart?.(text)}
        >
          {text}
        </Button>
      {/each}
    </section>
  {/if}
  {#if untold !== undefined}
    {@render failure(untold)}
  {/if}
  {#if unanswered !== undefined}
    <div class="flex flex-wrap items-center gap-2">
      <CredentialsLink failure={lastFailure} />
      {#if onchoosemodel && lastFailure !== undefined && isModelFailure(lastFailure)}
        <Button size="sm" variant="secondary" disabled={readOnly} onclick={onchoosemodel}>
          モデルを変更
        </Button>
      {/if}
      {#if stopped}
        <p role="status" class="flex items-center gap-1.5 text-sm text-muted-foreground">
          <Square class="size-3.5 shrink-0" aria-hidden="true" strokeWidth={1.75} />
          応答を停止しました
        </p>
      {/if}
      {#if onretry}
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={readOnly}
          onclick={() => onretry(unanswered)}
        >
          <RotateCcw class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
          再試行
        </Button>
      {/if}
    </div>
  {/if}
  {#each approvalRows.remaining as call (call.approvalId)}
    {@render request(call)}
  {/each}
  {#if bulk.length && !readOnly}
    <div
      role="group"
      aria-label="承認待ちの一括操作"
      class="flex w-full max-w-message flex-wrap items-center justify-end gap-2 rounded-xl border bg-card p-3"
    >
      <p class="me-auto basis-full text-sm sm:basis-auto">
        承認待ちが{bulk.length}件あります
        <span class="block text-xs text-muted-foreground">どれも今回だけ許可します。</span>
      </p>
      <Button
        size="sm"
        variant="secondary"
        disabled={resolvingAll}
        onclick={() => void resolveAll('deny')}
      >
        すべて拒否
      </Button>
      <Button size="sm" disabled={resolvingAll} onclick={() => void resolveAll('approve')}>
        {resolvingAll ? '反映しています…' : 'すべて承認'}
      </Button>
    </div>
  {/if}
  {#each live.draft ?? [] as block, index (index)}
    {#if block?.type === 'thinking' && block.text}
      <Message role="thinking" typing>{lastLine(block.text)}</Message>
    {:else if block?.type === 'text' && block.text && !isSuperseded(live.draft, index)}
      <Message role="assistant" streaming>{@render prose(block.text, true)}</Message>
    {/if}
  {/each}
  {#each optimistic as echo (echo.requestId)}
    <div class="flex flex-col items-end gap-1">
      <Message role="user" sending>{@render userContent(echo)}</Message>
      <SendingNote sent={echo.uploaded} />
    </div>
  {/each}
  {#if cue === 'pill'}
    <div role="status">
      <Message role="thinking" typing>
        {live.compacting === undefined ? '考えています' : COMPACTING_WORDS}
      </Message>
    </div>
  {/if}
  {#if Streamdown === 'failed' && hasPlainProse}
    <Callout.Root role="status">
      <CircleAlert aria-hidden="true" />
      <Callout.Title>書式を読み込めないため、返信をテキストで表示しています</Callout.Title>
      <div class="col-start-2 mt-2">
        <Button
          size="sm"
          variant="secondary"
          onclick={() => (formattingFailures > 1 ? location.reload() : (Streamdown = undefined))}
        >
          {formattingFailures > 1 ? 'ページを読み直す' : '書式を再読み込み'}
        </Button>
      </div>
    </Callout.Root>
  {/if}
</div>
