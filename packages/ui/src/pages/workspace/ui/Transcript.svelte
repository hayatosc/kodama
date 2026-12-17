<script lang="ts">
  import { CalendarClock, CircleAlert, Inbox } from '@lucide/svelte'
  import { Message, Streamdown, ToolCall, type PeerSender } from '#entities/message/index.js'
  import { ApprovalRequest } from '#features/resolve-tool-call/index.js'
  import { announce } from '#shared/lib/announce.js'
  import { watch } from '#shared/lib/effects/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import { Skeleton } from '#shared/ui/skeleton/index.js'
  import {
    assistantReplyKeys,
    contactOutcome,
    contactRecipient,
    replyAnnouncement,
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
    optimistic = [],
    readOnly = false,
    onresolve,
  }: {
    /** The agent's conversation and run, from its events. */
    live: AgentLive
    /** The registry rows, which name peer senders and contact targets. */
    agents: readonly SidebarAgent[]
    /** Whose conversation this is, so a switch does not announce the history again. */
    agentId?: string
    /** `AgentService.deferredCalls`; pending ones wait at the end of the conversation. */
    approvals?: readonly DeferredCallView[]
    /**
     * Sends shown before their transcript entry exists. They are not committed user messages:
     * a failed admission stays out of the history until a retry lands.
     */
    optimistic?: readonly { requestId: string; text: string; phase: 'sending' | 'failed' }[]
    readOnly?: boolean
    /** 承認 or 拒否 on a pending call. */
    onresolve?: (request: ResolveDeferredCallRequest) => void
  } = $props()

  const pending = $derived(approvals.filter((call) => call.state === 'pending'))
  const awaitingEcho = $derived(optimistic.some((echo) => echo.phase === 'sending'))
  const cue = $derived(workingCue(live, awaitingEcho))
  // A string of committed reply keys. Draft tokens do not change it, so the effect below stays idle.
  const replyMark = $derived(live.loaded ? assistantReplyKeys(live.items) : '')

  // Announce a committed reply once, after the conversation has been seen, not the snapshot that
  // opened it. The items themselves are read untracked: only a new key string schedules this.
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
      for (const item of live.items) {
        if (item.kind !== 'assistant' || previous.has(item.key)) continue
        announce(replyAnnouncement(item.text))
      }
    },
  )

  /** A thinking pill holds one sentence: the latest line. */
  function lastLine(text: string): string {
    return (
      text
        .trim()
        .split('\n')
        .filter((line) => line.trim())
        .at(-1) ?? ''
    )
  }

  /** The sender of a peer request, named and drawn from its registry row. */
  function senderOf(item: Extract<TurnItem, { kind: 'peer' }>): PeerSender {
    const row = agents.find((agent) => agent.agentId === item.senderAgentId)
    return {
      name: row?.displayName ?? '不明なエージェント',
      hop: item.hop,
      color: row?.avatar.color ?? 'system',
      pose: 'idle',
    }
  }

  /** One line after a tool's name: the contacted agent, or the first line of the result. */
  function summaryOf(item: Extract<TurnItem, { kind: 'tool' }>, result: string): string {
    const target = 'target' in item.args ? item.args['target'] : undefined
    if (item.name === 'contact_agent' && typeof target === 'string') {
      const recipient = contactRecipient(result)
      const row = agents.find((agent) => agent.agentId === recipient)
      return [row?.displayName ?? recipient ?? target, contactOutcome(result)]
        .filter(Boolean)
        .join(' · ')
    }
    const line = result.trim().split('\n')[0] ?? ''
    return Array.from(line).length > 40 ? `${Array.from(line).slice(0, 39).join('')}…` : line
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
    approval: '承認',
  }
</script>

<!--
  One agent's conversation, drawn from its events (Transcript in pages/workspace): the operator's
  messages, other agents' requests, the runs a reservation or an event started, the agent's
  thoughts, tool calls, and replies, a reply the model failed to give with the provider's error,
  then the calls waiting for approval and the reply being written. Replies and peer requests are
  Markdown, rendered by Streamdown as they stream.
-->
<div data-slot="transcript" data-loaded={live.loaded} class="flex flex-col gap-3">
  {#if !live.loaded}
    <!-- Reserved bubbles, so the first snapshot does not pop into an empty column. -->
    <div role="status" class="flex flex-col gap-3">
      <span class="sr-only">会話を読み込んでいます</span>
      <Skeleton class="ms-auto h-10 w-2/5 rounded-3xl" />
      <Skeleton class="h-16 w-3/5 max-w-message rounded-2xl" />
      <Skeleton class="ms-auto h-10 w-1/3 rounded-3xl" />
    </div>
  {/if}
  {#each live.items as item (item.key)}
    {#if item.kind === 'user'}
      <Message role="user">{item.text}</Message>
    {:else if item.kind === 'peer'}
      <Message role="peer" from={senderOf(item)}>
        <Streamdown content={item.text} />
      </Message>
    {:else if item.kind === 'scheduled'}
      <p class="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
        <CalendarClock class="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        予約で起動 ·
        <time datetime={new Date(item.nominalAt).toISOString()}>{clock(item.nominalAt)}</time>
      </p>
    {:else if item.kind === 'event'}
      <p class="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
        <Inbox class="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        {SOURCE_WORDS[item.source] ?? item.source} から {item.count} 件
      </p>
    {:else if item.kind === 'thinking'}
      <Message role="thinking" typing={cue === 'typing' && item.key === live.items.at(-1)?.key}
        >{lastLine(item.text)}</Message
      >
    {:else if item.kind === 'assistant'}
      <Message role="assistant"><Streamdown content={item.text} /></Message>
    {:else if item.kind === 'failed' || item.kind === 'attempt-error'}
      <Callout.Root
        variant={item.kind === 'failed' ? 'destructive' : 'neutral'}
        class="max-w-message"
      >
        <CircleAlert aria-hidden="true" />
        <Callout.Title
          >{item.kind === 'failed'
            ? '応答できませんでした'
            : 'モデルの呼び出しでエラーが発生しました'}</Callout.Title
        >
        {#if item.detail}
          <Callout.Description class="mono-xs line-clamp-3 break-all" title={item.detail}
            >{item.detail}</Callout.Description
          >
        {/if}
      </Callout.Root>
    {:else}
      {@const progress = live.tools[item.key]}
      {#if progress?.state === 'done'}
        <ToolCall
          class="w-full max-w-message"
          name={item.name}
          summary={summaryOf(item, progress.result)}
          state="done"
          durationMs={progress.durationMs}
          args={item.args}
          result={progress.result}
        />
      {:else if !progress || progress.state === 'error' || !live.running}
        <ToolCall
          class="w-full max-w-message"
          name={item.name}
          summary={summaryOf(item, '')}
          state="error"
          durationMs={progress?.durationMs ?? 0}
          args={item.args}
          error={progress?.result || '結果がありません'}
        />
      {:else}
        <ToolCall
          class="w-full max-w-message"
          name={item.name}
          summary={summaryOf(item, '')}
          state={progress.state}
          startedAt={progress.startedAt}
          durationMs={progress.durationMs}
          args={item.args}
        />
      {/if}
    {/if}
  {/each}
  {#each pending as call (call.approvalId)}
    <ApprovalRequest
      {call}
      {readOnly}
      onresolve={(decision, agentPermissions) =>
        onresolve?.({
          approvalId: call.approvalId,
          decision,
          ...(agentPermissions && { agentPermissions }),
        })}
    />
  {/each}
  {#each live.draft ?? [] as block, index (index)}
    {#if block?.type === 'thinking' && block.text}
      <Message role="thinking" typing>{lastLine(block.text)}</Message>
    {:else if block?.type === 'text' && block.text}
      <Message role="assistant" streaming><Streamdown content={block.text} streaming /></Message>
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
</div>
