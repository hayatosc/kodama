<script lang="ts">
  import { CalendarClock, Inbox } from '@lucide/svelte'
  import { Message, ToolCall, type PeerSender } from '#entities/message/index.js'
  import { ApprovalRequest } from '#features/resolve-tool-call/index.js'
  import { resolveTarget } from '../model/live.svelte.js'
  import type { SidebarAgent } from '#widgets/agent-sidebar/index.js'
  import type { AgentLive, TurnItem } from '../model/transcript.js'
  import type { DeferredCallView, ResolveDeferredCallRequest } from '@kodama/agents/protocol'

  let {
    live,
    agents,
    approvals = [],
    onresolve,
  }: {
    /** The agent's conversation and run, from its events. */
    live: AgentLive
    /** The registry rows, which name peer senders and contact targets. */
    agents: readonly SidebarAgent[]
    /** `AgentService.deferredCalls`; pending ones wait at the end of the conversation. */
    approvals?: readonly DeferredCallView[]
    /** 承認 or 拒否 on a pending call. */
    onresolve?: (approvalId: string, decision: ResolveDeferredCallRequest['decision']) => void
  } = $props()

  const pending = $derived(approvals.filter((call) => call.state === 'pending'))

  /** Markdown's paragraphs; rendering the rest comes with Streamdown. */
  function paragraphs(text: string): string[] {
    return text
      .split(/\n{2,}/)
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
  }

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
      name: row?.displayName ?? item.senderAgentId.slice(0, 8),
      agentId: item.senderAgentId,
      hop: item.hop,
      color: row?.avatar.color ?? 'system',
      pose: 'idle',
    }
  }

  /** One line after a tool's name: the contacted agent, or the first line of the result. */
  function summaryOf(item: Extract<TurnItem, { kind: 'tool' }>, result: string): string {
    const target = 'target' in item.args ? item.args['target'] : undefined
    if (item.name === 'contact_agent' && typeof target === 'string') {
      const row = resolveTarget(agents, target)
      return `${row?.displayName ?? target}${result ? ' · 返信あり' : ''}`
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
  thoughts, tool calls, and replies, then the calls waiting for approval and the reply being
  written. Replies show their paragraphs as text until Streamdown renders their Markdown.
-->
<div data-slot="transcript" class="flex flex-col gap-3">
  {#each live.items as item (item.key)}
    {#if item.kind === 'user'}
      <Message role="user">{item.text}</Message>
    {:else if item.kind === 'peer'}
      <Message role="peer" from={senderOf(item)}>
        {#each paragraphs(item.text) as part, index (index)}<p>{part}</p>{/each}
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
      <Message role="thinking">{lastLine(item.text)}</Message>
    {:else if item.kind === 'assistant'}
      <Message role="assistant">
        {#each paragraphs(item.text) as part, index (index)}<p>{part}</p>{/each}
      </Message>
    {:else}
      {@const progress = live.tools[item.toolCallId]}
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
      {:else if progress?.state === 'error' || !live.running}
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
          state="running"
          durationMs={0}
          args={item.args}
        />
      {/if}
    {/if}
  {/each}
  {#each pending as call (call.approvalId)}
    <ApprovalRequest {call} onresolve={(decision) => onresolve?.(call.approvalId, decision)} />
  {/each}
  {#if live.draft?.thinking && !live.draft.text}
    <Message role="thinking" typing>{lastLine(live.draft.thinking)}</Message>
  {/if}
  {#if live.draft?.text}
    <Message role="assistant" streaming>
      {#each paragraphs(live.draft.text) as part, index (index)}<p>{part}</p>{/each}
    </Message>
  {/if}
</div>
