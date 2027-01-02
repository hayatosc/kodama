<script lang="ts">
  import CalendarClock from '@lucide/svelte/icons/calendar-clock'
  import CircleAlert from '@lucide/svelte/icons/circle-alert'
  import Inbox from '@lucide/svelte/icons/inbox'
  import Paperclip from '@lucide/svelte/icons/paperclip'
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw'
  import Square from '@lucide/svelte/icons/square'
  import { validate } from 'uuid'
  import { DEDICATED_IDENTITY } from '#entities/agent/index.js'
  import {
    loadStreamdown,
    Message,
    ProseTree,
    ToolCall,
    type PeerSender,
  } from '#entities/message/index.js'
  import { ArtifactDialog, type LoadArtifact } from '#features/preview-artifact/index.js'
  import { ApprovalRequest, ChoiceRequest } from '#features/resolve-tool-call/index.js'
  import { announce } from '#shared/lib/announce.js'
  import { watch } from '#shared/lib/effects/index.js'
  import {
    formatToolDisplayName,
    mcpFailureWords,
    type McpToolDisplayMap,
  } from '#shared/lib/mcp.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import { Skeleton } from '#shared/ui/skeleton/index.js'
  import {
    approvalSlots,
    type ApprovalDecision,
    assistantReplyKeys,
    contactOutcome,
    contactRecipient,
    replyAnnouncement,
    stoppedInput,
    toolResultText,
    transcriptItems,
    workingCue,
    type AgentLive,
    type TurnItem,
  } from '../model/transcript.js'
  import type { SidebarAgent } from '#widgets/agent-sidebar/@x/chat-transcript.js'
  import type { OpeningTranscript } from '../model/opening.js'
  import type { DeferredCallView, ResolveDeferredCallRequest } from '@kodama/agents/protocol'
  import type { Snippet } from 'svelte'
  import type { Attachment } from 'svelte/attachments'

  let {
    live,
    settled = true,
    prose: parsed = {},
    agents,
    agentId = '',
    handoffs,
    loadArtifact,
    approvals = [],
    decisions = [],
    mcpTools,
    optimistic = [],
    readOnly = false,
    onresolve,
    onretry,
    onearlier,
  }: {
    live: AgentLive
    settled?: boolean
    prose?: OpeningTranscript['prose'] | undefined
    agents: readonly SidebarAgent[]
    agentId?: string
    handoffs?: Snippet<[requestId: string]>
    loadArtifact?: LoadArtifact
    approvals?: readonly DeferredCallView[]
    decisions?: readonly ApprovalDecision[]
    mcpTools?: McpToolDisplayMap
    optimistic?: readonly {
      requestId: string
      text: string
      phase: 'sending' | 'failed'
      attachments?: { filename: string }[]
    }[]
    readOnly?: boolean
    onresolve?: (request: ResolveDeferredCallRequest) => void | Promise<void>
    onretry?: (message: Extract<TurnItem, { kind: 'user' }>) => void
    onearlier?: () => Promise<void>
  } = $props()

  const approvalRows = $derived(approvalSlots(live, approvals, decisions))
  const awaitingEcho = $derived(optimistic.some((echo) => echo.phase === 'sending'))
  const failedEcho = $derived(optimistic.some((echo) => echo.phase === 'failed'))
  const stopped = $derived(awaitingEcho ? undefined : stoppedInput(live))
  const cue = $derived(workingCue(live, awaitingEcho))
  const items = $derived(transcriptItems(live))
  const replyMark = $derived(live.loaded ? assistantReplyKeys(items) : '')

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

  async function loadFormatting(): Promise<void> {
    if (loadingFormatting) return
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
    () => Streamdown === undefined && (!live.loaded || hasPlainProse || (settled && hasProse)),
    (needed) => {
      if (needed) void loadFormatting()
    },
  )

  let earlierFailed = $state(false)

  let loadingBefore: number | undefined

  async function loadEarlier(): Promise<void> {
    const before = live.earlier
    if (before === undefined || before === loadingBefore) return
    loadingBefore = before
    earlierFailed = false
    try {
      await onearlier?.()
    } catch {
      earlierFailed = live.earlier === before
    } finally {
      if (loadingBefore === before) loadingBefore = undefined
    }
  }

  function whenNear(_oldest: number): Attachment<HTMLElement> {
    return (element) => {
      const observer = new IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return
          observer.disconnect()
          void loadEarlier()
        },
        { scrollMargin: '100%' },
      )
      observer.observe(element)
      return () => observer.disconnect()
    }
  }

  let seenAgent = ''
  let seenMark = ''
  let seenFrom = 0
  watch(
    () =>
      live.loaded && settled
        ? { id: agentId, mark: replyMark, from: items[0]?.entryId ?? live.earlier ?? 0 }
        : undefined,
    (next) => {
      if (!next) return
      const known = seenFrom
      seenFrom = next.from
      if (seenAgent !== next.id) {
        seenAgent = next.id
        seenMark = next.mark
        return
      }
      if (next.mark === seenMark) return
      const previous = new Set(seenMark.split('\n'))
      seenMark = next.mark
      for (const item of items) {
        if (item.kind !== 'assistant' || previous.has(item.key) || item.entryId < known) continue
        announce(replyAnnouncement(item.text))
      }
    },
  )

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

  function resolveAgent(ref: string | undefined): SidebarAgent | undefined {
    if (!ref) return undefined
    const exact = agents.find((agent) => agent.agentId === ref)
    if (exact) return exact
    if (/^[0-9a-f-]{4,}$/i.test(ref)) {
      const lower = ref.toLowerCase()
      const matches = agents.filter((agent) => agent.agentId.toLowerCase().startsWith(lower))
      if (matches.length === 1) return matches[0]
    }
    return undefined
  }

  const HANDOFF_TOOLS = new Set(['propose_handoff', 'confirm_handoff', 'list_handoffs'])

  function toolArgs(item: Extract<TurnItem, { kind: 'tool' }>) {
    return HANDOFF_TOOLS.has(item.name) ? {} : item.args
  }

  function toolResult(item: Extract<TurnItem, { kind: 'tool' }>, result: string): string {
    return HANDOFF_TOOLS.has(item.name) ? '内容はカードで確認できます。' : result
  }

  function summaryOf(
    item: Extract<TurnItem, { kind: 'tool' }>,
    result: string,
    state: 'running' | 'error' | 'done' = 'done',
  ): string {
    const handoffSummary = (running: string, failed: string, done: string) =>
      state === 'running' ? running : state === 'error' ? failed : done
    if (item.name === 'propose_handoff')
      return handoffSummary(
        '提案を作成しています',
        '提案を作成できませんでした',
        '提案を作成しました',
      )
    if (item.name === 'confirm_handoff')
      return handoffSummary(
        '提案を確定しています',
        '提案を確定できませんでした',
        '提案を確定しました',
      )
    if (item.name === 'list_handoffs')
      return handoffSummary(
        '提案と受領を確認しています',
        '提案と受領を確認できませんでした',
        '提案と受領を確認しました',
      )
    const target = 'target' in item.args ? item.args['target'] : undefined
    if (item.name === 'contact_agent' && typeof target === 'string') {
      const recipient = contactRecipient(result)
      const row = resolveAgent(recipient) ?? resolveAgent(target)
      const label =
        row?.displayName ??
        (recipient && !validate(recipient)
          ? recipient
          : !validate(target)
            ? target
            : '不明なエージェント')
      return [label, contactOutcome(result)].filter(Boolean).join(' · ')
    }
    const line = result.trim().split('\n', 1)[0] ?? ''
    const limit = 40
    const characters = Array.from(line.slice(0, limit * 2))
    return characters.length > limit ? `${characters.slice(0, limit - 1).join('')}…` : line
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

{#snippet userContent(item: { text: string; attachments?: { filename: string }[] })}
  {item.text}{#each item.attachments ?? [] as file (file)}
    <span class="flex items-center gap-1.5 text-sm">
      <Paperclip class="size-4 shrink-0" aria-hidden="true" />{file.filename}
    </span>
  {/each}
{/snippet}

{#snippet request(call: DeferredCallView)}
  {#if call.prompt}
    <Message role="assistant"><p class="whitespace-pre-wrap">{call.prompt.question}</p></Message>
    {#key call.approvalId}
      <ChoiceRequest prompt={call.prompt} approvalId={call.approvalId} {readOnly} {onresolve} />
    {/key}
  {:else}
    <ApprovalRequest
      {call}
      toolLabel={formatToolDisplayName(call.toolName, mcpTools)}
      {readOnly}
      onresolve={(decision, options) =>
        onresolve?.({ approvalId: call.approvalId, decision, ...options })
      }
    />
  {/if}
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

<div
  data-slot="transcript"
  data-rendered={live.loaded}
  data-loaded={live.loaded && settled}
  class="flex flex-col gap-3"
>
  {#if !live.loaded}
    <div role="status" class="visible flex flex-col gap-3">
      <span class="sr-only">会話を読み込んでいます</span>
      <Skeleton class="ms-auto h-10 w-2/5 rounded-3xl" />
      <Skeleton class="h-16 w-3/5 max-w-message rounded-2xl" />
      <Skeleton class="ms-auto h-10 w-1/3 rounded-3xl" />
    </div>
  {/if}
  {#if onearlier && settled && live.earlier !== undefined}
    <div class="flex h-9 shrink-0 items-center justify-center">
      {#if earlierFailed}
        <Button type="button" size="sm" variant="secondary" onclick={() => void loadEarlier()}>
          <RotateCcw class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
          以前のメッセージを再読み込み
        </Button>
      {:else}
        <p class="text-sm text-muted-foreground" {@attach whenNear(live.earlier)}>
          以前のメッセージを読み込んでいます
        </p>
      {/if}
    </div>
  {/if}
  {#each items.filter((item) => !approvalRows.hidden.has(item.key)) as item (item.key)}
    {#if item.kind === 'user'}
      <Message role="user">{@render userContent(item)}</Message>
      {#if item.requestId}
        {@render handoffs?.(item.requestId)}
      {/if}
    {:else if item.kind === 'peer'}
      <Message role="peer" from={senderOf(item)}>
        {@render prose(item.text, false, item.key)}
      </Message>
    {:else if item.kind === 'scheduled'}
      <p class="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
        <CalendarClock class="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        予約で起動 ·
        <time datetime={new Date(item.nominalAt).toISOString()}>{clock(item.nominalAt)}</time>
      </p>
    {:else if item.kind === 'event'}
      {#if item.source !== 'approval'}
        <p class="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
          <Inbox class="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          {SOURCE_WORDS[item.source] ?? item.source} から {item.count} 件
        </p>
      {/if}
    {:else if item.kind === 'thinking'}
      <Message role="thinking" typing={cue === 'typing' && item.key === live.items.at(-1)?.key}>
        {lastLine(item.text)}
      </Message>
    {:else if item.kind === 'assistant'}
      <Message role="assistant">
        {#if item.plain}
          <p class="whitespace-pre-wrap">{item.text}</p>
        {:else}
          {@render prose(item.text, false, item.key)}
        {/if}
      </Message>
    {:else if item.kind === 'failed' || item.kind === 'attempt-error'}
      <Callout.Root
        variant={item.kind === 'failed' ? 'destructive' : 'neutral'}
        class="max-w-message"
      >
        <CircleAlert aria-hidden="true" />
        <Callout.Title>
          {item.kind === 'failed'
            ? '応答できませんでした'
            : 'モデルの呼び出しでエラーが発生しました'}
        </Callout.Title>
        {#if item.detail}
          <Callout.Description class="mono-xs line-clamp-3 break-all" title={item.detail}>
            {item.detail}
          </Callout.Description>
        {/if}
      </Callout.Root>
    {:else}
      {const progress = $derived(live.tools[item.key])}
      {const toolName = $derived(formatToolDisplayName(item.name, mcpTools))}
      {const slot = $derived(approvalRows.slots.get(item.key))}
      {#if typeof slot === 'string'}
        {const report = $derived(approvalRows.reports.get(item.key))}
        {#if report}
          <Message role="assistant"><p class="whitespace-pre-wrap">{report}</p></Message>
        {/if}
        <p role="status" class="text-sm text-muted-foreground">
          {report ? slot : `${toolName} · ${slot}`}
        </p>
      {:else if slot}
        {@render request(slot)}
      {:else if progress?.state === 'done'}
        {#if progress.artifacts?.length && loadArtifact}
          {#each progress.artifacts as file (file.artifactId)}
            <ArtifactDialog {file} {agentId} load={loadArtifact} />
          {/each}
        {:else}
          {const result = $derived(toolResultText(item.name, progress.result))}
          <ToolCall
            class="w-full max-w-message"
            name={toolName}
            summary={summaryOf(
              item,
              item.name === 'contact_agent' ? progress.result : result,
              'done',
            )}
            state="done"
            durationMs={progress.durationMs}
            args={toolArgs(item)}
            result={toolResult(item, result)}
          />
        {/if}
      {:else if !progress || progress.state === 'error' || !live.running}
        <ToolCall
          class="w-full max-w-message"
          name={toolName}
          summary={summaryOf(item, '', 'error')}
          state="error"
          durationMs={progress?.durationMs ?? 0}
          args={toolArgs(item)}
          error={progress?.result ? mcpFailureWords(progress.result) : '結果がありません'}
        />
      {:else}
        <ToolCall
          class="w-full max-w-message"
          name={toolName}
          summary={summaryOf(item, '', 'running')}
          state={progress.state}
          startedAt={progress.startedAt}
          durationMs={progress.durationMs}
          args={toolArgs(item)}
        />
      {/if}
    {/if}
  {/each}
  {#if stopped !== undefined}
    <div class="flex flex-wrap items-center gap-2">
      <p role="status" class="flex items-center gap-1.5 text-sm text-muted-foreground">
        <Square class="size-3.5 shrink-0" aria-hidden="true" strokeWidth={1.75} />
        応答を停止しました
      </p>
      {#if onretry && !failedEcho}
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={readOnly}
          onclick={() => onretry(stopped)}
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
  {#each live.draft ?? [] as block, index (index)}
    {#if block?.type === 'thinking' && block.text}
      <Message role="thinking" typing>{lastLine(block.text)}</Message>
    {:else if block?.type === 'text' && block.text}
      <Message role="assistant" streaming>{@render prose(block.text, true)}</Message>
    {/if}
  {/each}
  {#each optimistic as echo (echo.requestId)}
    <div class="flex flex-col items-end gap-1">
      <Message role="user" delivery={echo.phase}>{@render userContent(echo)}</Message>
      <p class="px-1 text-xs text-muted-foreground" role="status">
        {echo.phase === 'failed' ? '送信に失敗しました' : '送信中'}
      </p>
    </div>
  {/each}
  {#if cue === 'pill'}
    <div role="status">
      <Message role="thinking" typing>考えています</Message>
    </div>
  {/if}
  {#if Streamdown === 'failed' && hasPlainProse}
    <Callout.Root role="status">
      <CircleAlert aria-hidden="true" />
      <Callout.Title>書式を読み込めないため、返信をテキストで表示しています</Callout.Title>
      <div class="col-start-2 mt-2">
        <Button size="sm" variant="secondary" onclick={() => (Streamdown = undefined)}>
          書式を再読み込み
        </Button>
      </div>
    </Callout.Root>
  {/if}
</div>
