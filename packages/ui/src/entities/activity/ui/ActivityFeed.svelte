<script lang="ts">
  import { ArrowLeftRight, BookOpen, CalendarClock, Clock } from '@lucide/svelte'
  import { cn } from '#shared/lib/utils.js'
  import { formatActivityTime, type ActivityItem, type ActivityKind } from '../model/activity.js'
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

  /** Kinds drawn as a 16px icon; the rest are a dot. */
  const icons: Partial<Record<ActivityKind, Component>> = {
    alarm: Clock,
    cron: CalendarClock,
    peer: ArrowLeftRight,
    memory: BookOpen,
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
  node on a 1px line, and the body: the subject in bold and the detail muted. An event still in
  progress has the running dot, and says so to screen readers; a failure has the destructive dot
  and subject.
-->
<ol
  data-slot="activity-feed"
  class={cn('m-0 list-none p-0', compact ? 'text-sm/6' : 'text-base/6', className)}
>
  {#each items as item (item.id)}
    {@const Icon = icons[item.kind]}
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
          {:else if item.kind === 'error'}
            <span class={cn(dot, 'bg-destructive')}></span>
          {:else if Icon}
            <Icon class="text-muted-foreground" strokeWidth={1.75} />
          {:else}
            <span class={cn(dot, 'bg-muted-foreground')}></span>
          {/if}
        </span>
      </span>
      <span class={cn('min-w-0 flex-1', pad)}>
        <strong class={cn('font-semibold', item.kind === 'error' && 'text-destructive')}
          >{item.subject}</strong
        >
        {#if item.detail}<span class="text-muted-foreground">{item.detail}</span>{/if}
        {#if item.active}<span class="sr-only">（進行中）</span>{/if}
      </span>
    </li>
  {/each}
</ol>
