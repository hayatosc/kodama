<script lang="ts">
  import { CalendarClock, CircleAlert, Inbox, RotateCcw, Square } from '@lucide/svelte'
  import { loadStreamdown, Message, ToolCall, type PeerSender } from '#entities/message/index.js'
  import { ApprovalRequest, ChoiceRequest } from '#features/resolve-tool-call/index.js'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { announce } from '#shared/lib/announce.js'
  import { watch } from '#shared/lib/effects/index.js'
  import { formatToolDisplayName, type McpToolDisplayMap } from '#shared/lib/mcp.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import { Skeleton } from '#shared/ui/skeleton/index.js'
  import { resolveTarget } from '../model/agent-reference.js'
  import { toolView } from '../model/tool-view.js'
  import {
    approvalEntryKey,
    approvalSlots,
    type ApprovalDecision,
    assistantReplyKeys,
    replyAnnouncement,
    stoppedText,
    transcriptView,
    workingCue,
    type AgentLive,
    type TurnItem,
  } from '../model/transcript.js'
  import type { SidebarAgent } from '#widgets/agent-sidebar/index.js'
  import type { DeferredCallView, ResolveDeferredCallRequest } from '@kodama/agents/protocol'

  let {
    live,
    agents,
    agentId = '',
    approvals = [],
    decisions = [],
    mcpTools,
    optimistic = [],
    readOnly = false,
    onresolve,
    onretry,
  }: {
    live: AgentLive
    agents: readonly SidebarAgent[]
    agentId?: string
    approvals?: readonly DeferredCallView[]
    decisions?: readonly ApprovalDecision[]
    mcpTools?: McpToolDisplayMap
    optimistic?: readonly { requestId: string; text: string; phase: 'sending' | 'failed' }[]
    readOnly?: boolean
    onresolve?: (request: ResolveDeferredCallRequest) => void | Promise<void>
    onretry?: (text: string) => void
  } = $props()

  const approvalRows = $derived(approvalSlots(live, approvals, decisions))
  const awaitingEcho = $derived(optimistic.some((echo) => echo.phase === 'sending'))
  const failedEcho = $derived(optimistic.some((echo) => echo.phase === 'failed'))
  const stopped = $derived(awaitingEcho ? undefined : stoppedText(live))
  const cue = $derived(workingCue(live, awaitingEcho))
  const items = $derived(transcriptView(live).items)
  const replyMark = $derived(live.loaded ? assistantReplyKeys(items) : '')

  const hasProse = $derived(
    live.draft?.some((block) => block?.type === 'text' && block.text) ||
      items.some((item) => item.kind === 'assistant' || item.kind === 'peer'),
  )
  let Streamdown = $state.raw<Awaited<ReturnType<typeof loadStreamdown>> | 'loading' | 'failed'>()

  async function loadFormatting(): Promise<void> {
    Streamdown = 'loading'
    try {
      Streamdown = await loadStreamdown()
    } catch {
      Streamdown = 'failed'
    }
  }

  watch(
    () => Streamdown === undefined && hasProse,
    (needed) => {
      if (needed) void loadFormatting()
    },
  )

  let seenAgent = ''
  let seenMark = ''
  watch(
    () => (live.loaded ? { id: agentId, mark: replyMark } : undefined),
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
    return {
      name: row?.displayName ?? '不明なエージェント',
      color: row?.avatar.color ?? 'system',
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
        toolLabel={formatToolDisplayName(call.toolName, mcpTools)}
        recipientName={resolveTarget(agents, call.targetAgentId)?.displayName}
        {readOnly}
        onresolve={(decision, agentPermissions, scope) =>
          onresolve?.({
            approvalId: call.approvalId,
            decision,
            ...(agentPermissions && { agentPermissions }),
            ...(scope && { scope }),
          })}
      />
    {/if}
  </div>
{/snippet}

{#snippet prose(content: string, streaming = false)}
  {#if typeof Streamdown === 'function'}
    <Streamdown {content} {streaming} />
  {:else}
    <p class="whitespace-pre-wrap">{content}</p>
  {/if}
{/snippet}

<div
  data-slot="transcript"
  data-loaded={live.loaded}
  class="flex flex-col gap-3 **:data-entry-key:scroll-my-1 **:data-entry-key:focus:ring-2 **:data-entry-key:focus:ring-ring **:data-entry-key:focus:ring-offset-2 **:data-entry-key:focus:ring-offset-background"
>
  {#if !live.loaded}
    <div role="status" class="relative flex max-h-[34dvh] flex-col gap-3">
      <span class="sr-only">会話を読み込んでいます</span>
      <Skeleton class="ms-auto h-10 w-2/5 rounded-3xl" />
      <Skeleton class="h-16 w-3/5 max-w-message rounded-2xl" />
      <Skeleton class="ms-auto h-10 w-1/3 rounded-3xl" />
    </div>
  {/if}
  {#each items.filter((item) => !approvalRows.hidden.has(item.key)) as item (item.key)}
    {#if item.kind === 'user'}
      <Message role="user" entryKey={item.key}>{item.text}</Message>
    {:else if item.kind === 'peer'}
      <Message role="peer" entryKey={item.key} from={senderOf(item)}>
        {@render prose(item.text)}
      </Message>
    {:else if item.kind === 'scheduled'}
      <p
        data-entry-key={item.key}
        class="flex items-center justify-center gap-1.5 rounded-lg text-xs text-muted-foreground"
      >
        <CalendarClock class="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        予約で起動 ·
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
        {#if item.plain}<p class="whitespace-pre-wrap">{item.text}</p>{:else}{@render prose(
            item.text,
          )}{/if}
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
          <Callout.Description>
            {formatFailureReason(item.detail)}
          </Callout.Description>
        {/if}
      </Callout.Root>
    {:else}
      {@const progress = live.tools[item.key]}
      {@const toolName = formatToolDisplayName(item.name, mcpTools)}
      {@const slot = approvalRows.slots.get(item.key)}
      {#if typeof slot === 'string'}
        {@const report = approvalRows.reports.get(item.key)}
        {#if report}
          <Message role="assistant"><p class="whitespace-pre-wrap">{report}</p></Message>
        {/if}
        <p role="status" class="text-sm text-muted-foreground">
          {report ? slot : `${toolName} · ${slot}`}
        </p>
      {:else if slot}
        {@render request(slot)}
      {:else}
        <ToolCall
          class="w-full max-w-message"
          name={toolName}
          {...toolView(item, progress, live.running, agents)}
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
      <Message role="user" delivery={echo.phase}>{echo.text}</Message>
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
  {#if Streamdown === 'failed' && hasProse}
    <Callout.Root role="status">
      <CircleAlert aria-hidden="true" />
      <Callout.Title>書式を読み込めないため、返信をテキストで表示しています</Callout.Title>
      <div class="col-start-2 mt-2">
        <Button size="sm" variant="secondary" onclick={loadFormatting}>書式を再読み込み</Button>
      </div>
    </Callout.Root>
  {/if}
</div>
