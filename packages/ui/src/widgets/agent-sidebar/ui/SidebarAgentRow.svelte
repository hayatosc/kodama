<script lang="ts">
  import { resolve } from '$app/paths'
  import EllipsisVertical from '@lucide/svelte/icons/ellipsis-vertical'
  import { AgentAvatar, AgentStatusLine } from '#entities/agent/index.js'
  import { encodeAgentId } from '#shared/lib/agent-id-url.js'
  import { contextMenu, type ContextPoint } from '#shared/lib/context-menu.js'
  import { cn } from '#shared/lib/utils.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import {
    splitName,
    formatRelativeTime,
    formatUnread,
    type SidebarAgent,
  } from '../model/sidebar.js'
  import type { AgentMenuTarget } from '#features/manage-agent/index.js'

  let {
    agent,
    main = false,
    current,
    mobile,
    grouped,
    suggested = false,
    now,
    linkAgents,
    menuOpen,
    onselect,
    onmenu,
  }: {
    agent: SidebarAgent
    main?: boolean
    current: boolean
    mobile: boolean
    grouped: boolean
    suggested?: boolean
    now: Date
    linkAgents: boolean
    menuOpen: boolean
    onselect: () => void
    onmenu?: (target: AgentMenuTarget | null) => void
  } = $props()

  let trigger = $state<HTMLButtonElement | null>(null)
  let pressedOpen = false
  const name = $derived(splitName(agent.displayName))
  const rowLink = $derived(
    cn(
      'flex w-full min-w-0 items-center gap-3 rounded-xl px-3 py-2 text-start',
      '@max-[14rem]/sidebar:gap-1 @max-[14rem]/sidebar:ps-1',
      'transition-colors hover:bg-accent aria-current:bg-muted',
      onmenu && 'pe-10 pointer-coarse:pe-11',
      suggested && 'bg-accent',
    ),
  )

  function selectFromLink(event: MouseEvent): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return
    event.preventDefault()
    onselect()
  }

  function openMenu(point?: ContextPoint): void {
    if (trigger) onmenu?.({ agentId: agent.agentId, trigger, point })
  }

  const context = contextMenu(openMenu)

  function trackTriggerPress(event: PointerEvent): void {
    pressedOpen = event.button === 0 && menuOpen
    if (pressedOpen) onmenu?.(null)
  }

  function toggleMenu(): void {
    if (!trigger) return
    if (pressedOpen) {
      pressedOpen = false
      trigger.focus({ preventScroll: true })
      return
    }
    if (menuOpen) onmenu?.(null)
    else openMenu()
  }
</script>

{#snippet metadata()}
  {#if agent.unread === null}
    <span class="shrink-0 text-xs text-muted-foreground" title="未読数不明">
      <span class="sr-only">未読数不明</span><span aria-hidden="true">—</span>
    </span>
  {:else if agent.unread > 0}
    <Badge
      class="min-w-5 justify-center self-center rounded-full bg-live px-1.5 text-primary-foreground @max-[14rem]/sidebar:self-start"
    >
      <span class="sr-only">未読 </span>{formatUnread(agent.unread)}<span class="sr-only">
        件
      </span>
    </Badge>
  {:else}
    <time datetime={agent.latestAt} class="shrink-0 text-xs text-muted-foreground">
      {formatRelativeTime(agent.latestAt, now)}
    </time>
  {/if}
{/snippet}

{#snippet agentBody()}
  <span class="shrink-0 @max-[14rem]/sidebar:hidden">
    <AgentAvatar
      {...agent.avatar}
      size={main ? 56 : mobile ? 40 : 36}
      badge={main || agent.kind !== 'dedicated'}
    />
  </span>
  <span class="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2">
    {#if main}
      <span class="text-xs text-muted-foreground">メイン</span>
    {/if}
    <span class={cn('flex min-w-0', main && 'col-span-2 row-start-2')}>
      <span
        class={cn('flex min-w-0 flex-1 truncate', main ? 'type-lg' : 'font-semibold')}
        title={agent.displayName}
      >
        {#if name.end}
          <span class="sr-only">{agent.displayName}</span>
          <span aria-hidden="true" class="truncate whitespace-pre">{name.start}</span><span
            aria-hidden="true"
            class="max-w-[55%] shrink-0 truncate whitespace-pre"
          >
            {name.end}
          </span>
        {:else}
          <span dir="auto" class="truncate">{name.start}</span>
        {/if}
      </span>
    </span>
    <span class="col-start-2 row-start-1 flex items-center">{@render metadata()}</span>
    <span class="col-span-2 block truncate text-sm" title={agent.latest}>
      {#if agent.awaitingReply && !grouped}
        <span class="font-semibold text-running">確認待ち</span>
        {#if agent.latest}<span class="text-muted-foreground"> · {agent.latest}</span>{/if}
      {:else}
        <AgentStatusLine status={agent.status} latest={agent.latest} compact={!main} />
      {/if}
    </span>
  </span>
{/snippet}
{#if linkAgents}
  <a
    href={resolve('/(workspace)/agents/[id]', { id: encodeAgentId(agent.agentId) })}
    aria-current={current ? 'true' : undefined}
    data-agent-id={agent.agentId}
    class={rowLink}
    {@attach onmenu ? context : undefined}
    onclick={selectFromLink}
  >
    {@render agentBody()}
  </a>
{:else}
  <button
    type="button"
    aria-current={current ? 'true' : undefined}
    data-agent-id={agent.agentId}
    class={rowLink}
    {@attach onmenu ? context : undefined}
    onclick={onselect}
  >
    {@render agentBody()}
  </button>
{/if}
{#if onmenu}
  <Button
    bind:ref={trigger}
    variant="ghost"
    size="icon-sm"
    class="absolute inset-e-1.5 top-1/2 -translate-y-1/2 rounded-full pointer-coarse:inset-e-0.5"
    aria-label={`${agent.displayName} の操作`}
    aria-haspopup="menu"
    aria-expanded={menuOpen}
    onpointerdown={trackTriggerPress}
    onpointercancel={() => (pressedOpen = false)}
    onclick={toggleMenu}
  >
    <EllipsisVertical aria-hidden="true" strokeWidth={1.75} />
  </Button>
{/if}
