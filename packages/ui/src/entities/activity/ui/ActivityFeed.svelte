<script lang="ts">
  import ArrowLeftRight from '@lucide/svelte/icons/arrow-left-right'
  import CalendarClock from '@lucide/svelte/icons/calendar-clock'
  import Check from '@lucide/svelte/icons/check'
  import CircleAlert from '@lucide/svelte/icons/circle-alert'
  import Clock3 from '@lucide/svelte/icons/clock-3'
  import MessageCircle from '@lucide/svelte/icons/message-circle'
  import Plug from '@lucide/svelte/icons/plug'
  import Send from '@lucide/svelte/icons/send'
  import ShieldCheck from '@lucide/svelte/icons/shield-check'
  import Square from '@lucide/svelte/icons/square'
  import { cn } from '#shared/lib/utils.js'
  import { ExpandButton } from '#shared/ui/button/index.js'
  import {
    ACTIVITY_SOURCE_WORDS,
    ACTIVITY_STATUS_WORDS,
    formatActivityDay,
    type ActivityItem,
    type ActivitySource,
  } from '../model/activity.js'
  import type { Component } from 'svelte'

  let {
    items,
    compact = false,
    now = new Date(),
    onrequest,
    class: className,
  }: {
    items: readonly ActivityItem[]
    compact?: boolean
    now?: Date
    onrequest?: ((key: string) => void) | undefined
    class?: string
  } = $props()

  const icons: Record<ActivitySource, Component> = {
    schedule: CalendarClock,
    contact: ArrowLeftRight,
    peer: ArrowLeftRight,
    approval: ShieldCheck,
    outbox: Send,
    mcp: Plug,
    run: MessageCircle,
    task: Check,
  }

  let expanded = $state(false)
  const limit = 3
  const shown = $derived(compact && !expanded ? items.slice(0, limit) : items)

  function day(item: ActivityItem): string {
    return item.status && item.status !== 'completed'
      ? '現在の作業'
      : formatActivityDay(item.at, now)
  }

  const groups = $derived(Map.groupBy(shown, day))

  function iconOf(item: ActivityItem): Component {
    if (item.outcome === 'failed' || item.status === 'blocked') return CircleAlert
    if (item.outcome === 'cancelled') return Square
    if (item.status === 'waiting') return ShieldCheck
    if (item.status === 'in_progress') return Clock3
    return icons[item.source]
  }
</script>

{#snippet row(item: ActivityItem)}
  {const Icon = $derived(iconOf(item))}
  {const state = $derived(item.status ?? item.outcome)}
  {const date = $derived(new Date(item.at))}
  {const today = $derived(formatActivityDay(item.at, now))}
  <span
    aria-hidden="true"
    class={cn(
      'grid size-7 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground',
      item.status === 'in_progress' && 'bg-live-soft text-live',
      item.status === 'waiting' && 'bg-running-soft text-running',
      (item.outcome === 'failed' || item.status === 'blocked') &&
        'bg-destructive-soft text-destructive',
    )}
  >
    <Icon class="size-4" strokeWidth={1.75} />
  </span>
  <span class="flex min-w-0 flex-1 flex-col gap-0.5 wrap-anywhere">
    <span class="line-clamp-2 font-semibold">
      <span class="sr-only">{`${ACTIVITY_SOURCE_WORDS[item.source]}: `}</span>{item.summary}
    </span>
    {#if item.detail && item.detail !== item.summary}
      <span class="line-clamp-2 text-sm text-muted-foreground">{item.detail}</span>
    {/if}
    <span class="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
      {#if state && ACTIVITY_STATUS_WORDS[state]}
        <span
          class={cn(
            (state === 'failed' || state === 'blocked') && 'text-destructive',
            state === 'in_progress' && 'text-live',
            state === 'waiting' && 'text-running',
          )}
        >
          {ACTIVITY_STATUS_WORDS[state]}
        </span>
      {/if}
      <time datetime={item.at} class="tabular-nums">
        {#if day(item) !== today && today !== '今日'}{`${today} `}{/if}
        {String(date.getHours()).padStart(2, '0')}:{String(date.getMinutes()).padStart(2, '0')}
      </time>
      {#if item.unread}<span class="text-live">未読</span>{/if}
    </span>
  </span>
{/snippet}

<div data-slot="activity-feed" class={cn(compact ? 'text-sm' : 'text-base', className)}>
  {#if shown.length}
    {#each groups as [label, rows], index (label)}
      <h4
        class={cn(
          'px-1 pb-1',
          compact ? 'text-xs font-normal text-muted-foreground' : 'text-sm font-semibold',
          index > 0 && 'pt-3',
        )}
      >
        {label}
      </h4>
      <ol class="m-0 list-none p-0">
        {#each rows as item (item.id)}
          {const key = $derived(item.entryKey)}
          <li data-source={item.source}>
            {#if key && onrequest}
              <button
                type="button"
                class="flex w-full items-start gap-2.5 rounded-lg px-1 py-2 text-start transition-colors hover:bg-accent focus-visible:bg-accent"
                onclick={() => onrequest?.(key)}
              >
                {@render row(item)}
                <span class="sr-only">
                  {item.status === 'waiting' ? '確認内容を表示' : '会話を表示'}
                </span>
              </button>
            {:else}
              <div class="flex items-start gap-2.5 px-1 py-2">
                {@render row(item)}
              </div>
            {/if}
          </li>
        {/each}
      </ol>
    {/each}
    {#if compact && items.length > limit}
      <ExpandButton
        bind:expanded
        class="mt-1 w-full text-muted-foreground"
        expandLabel={`ほか${items.length - limit}件を表示`}
        collapseLabel="表示を減らす"
      />
    {/if}
  {:else}
    <p class="px-1 py-2 text-sm text-muted-foreground">まだ作業の履歴はありません</p>
  {/if}
</div>
