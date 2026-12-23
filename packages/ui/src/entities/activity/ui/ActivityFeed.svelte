<script lang="ts">
  import ArrowLeftRight from '@lucide/svelte/icons/arrow-left-right'
  import CalendarClock from '@lucide/svelte/icons/calendar-clock'
  import Plug from '@lucide/svelte/icons/plug'
  import Send from '@lucide/svelte/icons/send'
  import ShieldCheck from '@lucide/svelte/icons/shield-check'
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
    items: readonly ActivityItem[]
    compact?: boolean
    now?: Date
    class?: string
  } = $props()

  const icons: Partial<Record<ActivitySource, Component>> = {
    schedule: CalendarClock,
    contact: ArrowLeftRight,
    approval: ShieldCheck,
    outbox: Send,
    mcp: Plug,
  }

  const outcomeWords: Partial<Record<CompletionOutcome, string>> = {
    failed: '失敗',
    cancelled: '取り消し',
    unanswered: '未回答',
  }

  const dot = cn('size-2 rounded-full border border-transparent')

  const rail = cn(
    'relative flex w-4 shrink-0 justify-center self-stretch',
    'before:absolute before:inset-y-0 before:w-px before:bg-border forced-colors:before:bg-canvas-text',
    'group-first/item:before:top-3.5 group-last/item:before:bottom-auto group-last/item:before:h-3.5 group-only/item:before:hidden',
  )
</script>

<ol
  data-slot="activity-feed"
  class={cn('m-0 list-none p-0', compact ? 'text-sm/6' : 'text-base/6', className)}
>
  {#each items as item (item.id)}
    {const Icon = $derived(icons[item.source])}
    {const pad = $derived(compact ? 'py-1' : 'py-1.5')}
    <li class="group/item flex items-start gap-3">
      <time
        datetime={item.at}
        class={cn(
          'shrink-0 text-end font-mono text-xs/6 text-muted-foreground',
          compact ? 'w-11' : 'w-12',
          pad,
        )}
      >
        {formatActivityTime(item.at, now)}
      </time>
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
        <span class="sr-only">{ACTIVITY_SOURCE_WORDS[item.source]}:</span>
        <span
          class={cn(
            item.unread && 'font-semibold',
            item.outcome === 'failed' && 'text-destructive',
          )}
        >
          {item.summary}
        </span>
        {#if item.outcome && outcomeWords[item.outcome]}
          <span class="text-muted-foreground">· {outcomeWords[item.outcome]}</span>
        {/if}
        {#if item.active}<span class="sr-only">（進行中）</span>{/if}
      </span>
    </li>
  {/each}
</ol>
