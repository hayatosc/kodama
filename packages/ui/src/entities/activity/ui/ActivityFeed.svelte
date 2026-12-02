<script lang="ts">
  import { ArrowLeftRight, CalendarClock, Plug, Send, ShieldCheck } from '@lucide/svelte'
  import { cn } from '#shared/lib/utils.js'
  import {
    ACTIVITY_SOURCE_WORDS,
    formatActivityTime,
    type ActivityItem,
    type ActivitySource,
  } from '../model/activity.js'
  import type { CompletionOutcome } from '@kodama/agents/protocol'
  import type { Component } from 'svelte'

  let {
    items,
    compact = false,
    now = new Date(),
    class: className,
  }: {
    /** Newest first. */
    items: readonly ActivityItem[]
    /** The right pane's narrower form: a 44px time column and 14px text. */
    compact?: boolean
    /** The time the feed's times are written against; mock data passes a fixed one. */
    now?: Date
    class?: string
  } = $props()

  /** Sources drawn as a 16px icon; the run in progress is the running dot. */
  const icons: Partial<Record<ActivitySource, Component>> = {
    schedule: CalendarClock,
    contact: ArrowLeftRight,
    approval: ShieldCheck,
    outbox: Send,
    mcp: Plug,
  }

  /** How work that did not succeed ended, written after the summary. */
  const outcomeWords: Partial<Record<CompletionOutcome, string>> = {
    failed: '失敗',
    cancelled: '取り消し',
    unanswered: '未回答',
  }

  /** A node's dot; the transparent border is what forced colors mode draws. */
  const dot = cn('size-2 rounded-full border border-transparent')

  /** The 1px timeline rail centered behind the node column, from first item to last. */
  const rail = cn(
    'relative flex w-4 shrink-0 justify-center self-stretch',
    'before:absolute before:inset-y-0 before:w-px before:bg-border forced-colors:before:bg-canvas-text',
    'group-first/item:before:top-3.5 group-last/item:before:bottom-auto group-last/item:before:h-3.5 group-only/item:before:hidden',
  )
</script>

<!--
  design/components/ActivityFeed: a timeline, newest first. Each row is a right-aligned time, a
  node on a 1px line, and the body: the summary, bold until it is read, then how it ended unless
  it succeeded. The node is the source's icon; work in progress has the running dot and says so
  to screen readers, and a failure has the destructive dot and summary.
-->
<ol
  data-slot="activity-feed"
  class={cn('m-0 list-none p-0', compact ? 'text-sm/6' : 'text-base/6', className)}
>
  {#each items as item (item.id)}
    {@const Icon = icons[item.source]}
    {@const pad = compact ? 'py-1' : 'py-1.5'}
    <li class="group/item flex items-start gap-3">
      <time
        datetime={item.at}
        class={cn(
          'shrink-0 text-end font-mono text-xs/6 text-muted-foreground',
          compact ? 'w-11' : 'w-12',
          pad,
        )}>{formatActivityTime(item.at, now)}</time
      >
      <!-- The ::before line runs centered through the node column, from first node to last. -->
      <span aria-hidden="true" class={cn(rail, pad)}>
        <span class="relative z-1 grid h-6 w-4 place-items-center bg-background">
          {#if item.active}
            <span class={cn(dot, 'bg-running motion-safe:animate-running')}></span>
          {:else if item.outcome === 'failed'}
            <span class={cn(dot, 'bg-destructive')}></span>
          {:else if Icon}
            <Icon class="text-muted-foreground" strokeWidth={1.75} />
          {:else}
            <span class={cn(dot, 'bg-muted-foreground')}></span>
          {/if}
        </span>
      </span>
      <span class={cn('min-w-0 flex-1', pad)}>
        <span class="sr-only">{ACTIVITY_SOURCE_WORDS[item.source]}: </span>
        <span
          class={cn(
            item.unread && 'font-semibold',
            item.outcome === 'failed' && 'text-destructive',
          )}>{item.summary}</span
        >
        {#if item.outcome && outcomeWords[item.outcome]}
          <span class="text-muted-foreground"> · {outcomeWords[item.outcome]}</span>
        {/if}
        {#if item.active}<span class="sr-only">（進行中）</span>{/if}
      </span>
    </li>
  {/each}
</ol>
