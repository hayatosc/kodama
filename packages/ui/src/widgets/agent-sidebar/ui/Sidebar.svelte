<script lang="ts">
  import { resolve } from '$app/paths'
  import { EllipsisVertical, Search, Settings, X } from '@lucide/svelte'
  import { tick } from 'svelte'
  import { AgentAvatar, STATUS_WORDS, statusTextVariants } from '#entities/agent/index.js'
  import { AgentCreateMenu, AgentMenu } from '#features/manage-agent/index.js'
  import { encodeAgentId } from '#shared/lib/agent-id-url.js'
  import { cn } from '#shared/lib/utils.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import {
    formatRelativeTime,
    formatUnread,
    sortAgents,
    type SidebarAgent,
  } from '../model/sidebar.js'
  import type { AgentSummary } from '@kodama/agents/protocol'

  let {
    agents,
    mainAgentId,
    currentAgentId,
    account,
    linkAgents = false,
    onselect,
    onsettings,
    onclose,
    summaries,
    onchanged,
    mobile = false,
    now = new Date(),
    class: className,
  }: {
    agents: readonly SidebarAgent[]
    mainAgentId?: string
    currentAgentId?: string
    account: { name: string }
    linkAgents?: boolean
    onselect?: (agentId: string) => void
    onsettings?: (agentId?: string) => void
    onclose?: () => void
    summaries?: readonly AgentSummary[]
    onchanged?: (agentId: string) => Promise<void>
    mobile?: boolean
    now?: Date
    class?: string
  } = $props()

  let menu: { agentId: string; x: number; y: number } | null = $state(null)
  let pressedOpen: string | undefined
  let query = $state('')
  let searchOpen = $state(false)
  let searchInput: HTMLInputElement | null = $state(null)

  async function toggleSearch(): Promise<void> {
    if (searchOpen) {
      query = ''
      searchOpen = false
      return
    }
    searchOpen = true
    await tick()
    searchInput?.focus()
  }

  function closeSearch(): void {
    query = ''
    searchOpen = false
  }

  function canManage(agentId: string): boolean {
    if (!summaries || !onchanged) return false
    return summaries.some((agent) => agent.agentId === agentId && agent.kind === 'working')
  }

  function openContext(event: MouseEvent, agentId: string): void {
    if (!canManage(agentId)) return
    event.preventDefault()
    menu = { agentId, x: event.clientX, y: event.clientY }
  }

  function trackTriggerPress(event: PointerEvent, agentId: string): void {
    pressedOpen = undefined
    if (event.button !== 0 || menu?.agentId !== agentId) return
    pressedOpen = agentId
    menu = null
  }

  function trackTriggerCancel(agentId: string): void {
    if (pressedOpen === agentId) pressedOpen = undefined
  }

  function openMenuAt(event: MouseEvent, agentId: string): void {
    const button = event.currentTarget
    if (!(button instanceof HTMLElement)) return
    if (pressedOpen === agentId) {
      pressedOpen = undefined
      button.focus({ preventScroll: true })
      return
    }
    if (menu?.agentId === agentId) {
      menu = null
      return
    }
    const rect = button.getBoundingClientRect()
    menu = { agentId, x: rect.left, y: rect.bottom + 4 }
  }

  const main = $derived(
    agents.find((agent) => agent.kind === 'working' && agent.agentId === mainAgentId),
  )
  const workingAgents = $derived(
    sortAgents(agents.filter((agent) => agent.kind === 'working' && agent !== main)),
  )
  const systemAgents = $derived(sortAgents(agents.filter((agent) => agent.kind === 'dedicated')))
  const needle = $derived(query.trim().toLocaleLowerCase())
  const matches = (agent: SidebarAgent): boolean =>
    needle === '' ||
    [agent.displayName, agent.slug ?? ''].some((value) =>
      value.toLocaleLowerCase().includes(needle),
    )
  const shownMain = $derived(main && matches(main) ? main : undefined)
  const shownWorking = $derived(workingAgents.filter(matches))
  const shownSystem = $derived(systemAgents.filter(matches))
  const noMatches = $derived(
    needle !== '' && !shownMain && shownWorking.length === 0 && shownSystem.length === 0,
  )

  async function created(agent: AgentSummary): Promise<void> {
    await onchanged?.(agent.agentId)
    onselect?.(agent.agentId)
  }

  const rowLink = cn(
    'flex w-full min-w-0 items-center gap-3 rounded-xl px-3 py-2 text-start',
    'transition-colors hover:bg-accent aria-current:bg-muted',
  )

  function selectFromLink(event: MouseEvent, agentId: string): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return
    }
    event.preventDefault()
    onselect?.(agentId)
  }
</script>

<nav
  aria-label="エージェント"
  data-slot="sidebar"
  data-mobile={mobile || undefined}
  class={cn(
    'flex h-full flex-col gap-0.5 overflow-y-auto',
    mobile ? 'w-full bg-background p-2' : 'w-sidebar bg-sidebar p-3',
    className,
  )}
>
  {#if mobile}
    <div class="flex items-center gap-2 px-2 pb-1">
      <h1 class="flex-1 font-display text-3xl/9 font-semibold tracking-tight">Kodama</h1>
      <Button
        variant="secondary"
        size="icon-sm"
        class="rounded-full bg-background"
        aria-label="設定"
        onclick={() => onsettings?.()}
      >
        <Settings aria-hidden="true" strokeWidth={1.75} />
      </Button>
      {#if onclose}
        <Button
          variant="secondary"
          size="icon-sm"
          class="rounded-full bg-background"
          aria-label="閉じる"
          onclick={onclose}
        >
          <X aria-hidden="true" strokeWidth={1.75} />
        </Button>
      {/if}
    </div>
  {/if}

  {#if shownMain}
    {@const main = shownMain}
    {@const manageable = canManage(main.agentId)}
    {#snippet mainBody()}
      <AgentAvatar {...main.avatar} size={56} />
      <span class="min-w-0 flex-1">
        <span class="block text-xs text-muted-foreground">メイン</span>
        <span class="flex items-baseline gap-2">
          <span class="type-lg min-w-0 flex-1 truncate">{main.displayName}</span>
          {#if main.unread === null}
            <span class="shrink-0 text-xs text-muted-foreground">未読数不明</span>
          {:else if main.unread > 0}
            <Badge
              class="min-w-5 justify-center self-center rounded-full bg-live px-1.5 text-primary-foreground"
            >
              <span class="sr-only">未読 </span>{formatUnread(main.unread)}<span class="sr-only">
                件
              </span>
            </Badge>
          {:else}
            <time datetime={main.latestAt} class="shrink-0 text-xs text-muted-foreground">
              {formatRelativeTime(main.latestAt, now)}
            </time>
          {/if}
        </span>
        <span class="block truncate text-sm text-muted-foreground">
          <span class={statusTextVariants({ status: main.status }) || undefined}>
            {STATUS_WORDS[main.status]}
          </span>
          {#if main.latest}· {main.latest}{/if}
        </span>
      </span>
    {/snippet}

    <div class="relative mb-1">
      {#if linkAgents}
        <a
          href={resolve('/(workspace)/agents/[id]', { id: encodeAgentId(main.agentId) })}
          aria-current={main.agentId === currentAgentId ? 'true' : undefined}
          data-agent-id={main.agentId}
          class={cn(rowLink, manageable && 'pe-10')}
          onclick={(event) => selectFromLink(event, main.agentId)}
          oncontextmenu={(event) => openContext(event, main.agentId)}
        >
          {@render mainBody()}
        </a>
      {:else}
        <button
          type="button"
          aria-current={main.agentId === currentAgentId ? 'true' : undefined}
          data-agent-id={main.agentId}
          class={cn(rowLink, manageable && 'pe-10')}
          onclick={() => onselect?.(main.agentId)}
          oncontextmenu={(event) => openContext(event, main.agentId)}
        >
          {@render mainBody()}
        </button>
      {/if}
      {#if manageable}
        <Button
          id={`agent-menu-trigger-${main.agentId}`}
          variant="ghost"
          size="icon-sm"
          class="absolute inset-e-1.5 top-1/2 -translate-y-1/2 rounded-full"
          aria-label={`${main.displayName} の操作`}
          aria-haspopup="menu"
          aria-expanded={menu?.agentId === main.agentId}
          onpointerdown={(event) => trackTriggerPress(event, main.agentId)}
          onpointercancel={() => trackTriggerCancel(main.agentId)}
          onclick={(event) => openMenuAt(event, main.agentId)}
        >
          <EllipsisVertical aria-hidden="true" strokeWidth={1.75} />
        </Button>
      {/if}
    </div>
  {/if}

  {#snippet agentList(list: readonly SidebarAgent[], dedicated: boolean)}
    <ul class="flex flex-col gap-1">
      {#each list as agent (agent.agentId)}
        {@const manageable = canManage(agent.agentId)}
        {#snippet agentBody()}
          <AgentAvatar {...agent.avatar} size={mobile ? 40 : 36} badge={!dedicated} />
          <span class="min-w-0 flex-1">
            <span class="flex items-baseline gap-2">
              <span class="min-w-0 flex-1 truncate font-semibold">{agent.displayName}</span>
              {#if agent.unread === null}
                <span class="shrink-0 text-xs text-muted-foreground">未読数不明</span>
              {:else if agent.unread > 0}
                <Badge
                  class="min-w-5 justify-center self-center rounded-full bg-live px-1.5 text-primary-foreground"
                >
                  <span class="sr-only">未読 </span>{formatUnread(agent.unread)}<span
                    class="sr-only"
                  >
                    件
                  </span>
                </Badge>
              {:else}
                <time datetime={agent.latestAt} class="shrink-0 text-xs text-muted-foreground">
                  {formatRelativeTime(agent.latestAt, now)}
                </time>
              {/if}
            </span>
            <span class="block truncate text-sm text-muted-foreground">
              <span class="sr-only">{STATUS_WORDS[agent.status]}: </span>{agent.latest}
            </span>
          </span>
        {/snippet}

        <li class="relative" oncontextmenu={(event) => openContext(event, agent.agentId)}>
          {#if linkAgents}
            <a
              href={resolve('/(workspace)/agents/[id]', { id: encodeAgentId(agent.agentId) })}
              aria-current={agent.agentId === currentAgentId ? 'true' : undefined}
              data-agent-id={agent.agentId}
              class={cn(rowLink, manageable && 'pe-10')}
              onclick={(event) => selectFromLink(event, agent.agentId)}
            >
              {@render agentBody()}
            </a>
          {:else}
            <button
              type="button"
              aria-current={agent.agentId === currentAgentId ? 'true' : undefined}
              data-agent-id={agent.agentId}
              class={cn(rowLink, manageable && 'pe-10')}
              onclick={() => onselect?.(agent.agentId)}
            >
              {@render agentBody()}
            </button>
          {/if}
          {#if manageable}
            <Button
              id={`agent-menu-trigger-${agent.agentId}`}
              variant="ghost"
              size="icon-sm"
              class="absolute inset-e-1.5 top-1/2 -translate-y-1/2 rounded-full"
              aria-label={`${agent.displayName} の操作`}
              aria-haspopup="menu"
              aria-expanded={menu?.agentId === agent.agentId}
              onpointerdown={(event) => trackTriggerPress(event, agent.agentId)}
              onpointercancel={() => trackTriggerCancel(agent.agentId)}
              onclick={(event) => openMenuAt(event, agent.agentId)}
            >
              <EllipsisVertical aria-hidden="true" strokeWidth={1.75} />
            </Button>
          {/if}
        </li>
      {/each}
    </ul>
  {/snippet}

  <div class="flex items-center gap-0.5 ps-3 pe-1 pt-3 pb-1">
    <h2 class="flex-1 text-xs font-normal text-muted-foreground">エージェント</h2>
    <Button
      variant="ghost"
      size="icon-sm"
      class="shrink-0 rounded-full text-muted-foreground hover:text-foreground"
      aria-label="エージェントを検索"
      aria-expanded={searchOpen}
      onclick={() => void toggleSearch()}
    >
      <Search class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
    </Button>
    <AgentCreateMenu variant="ghost-icon" oncreated={created} />
  </div>

  {#if searchOpen}
    <div class="relative px-1 pb-2">
      <Search
        class="pointer-events-none absolute inset-s-3.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
        strokeWidth={1.75}
      />
      <Input
        bind:ref={searchInput}
        type="search"
        class="h-8 bg-background px-8 text-sm"
        placeholder="エージェントを検索"
        aria-label="エージェントを検索"
        bind:value={query}
        onkeydown={(event) => {
          if (event.key === 'Escape') closeSearch()
        }}
      />
      <button
        type="button"
        class="absolute inset-e-2 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 pointer-coarse:size-9"
        aria-label="検索をクリア"
        onclick={closeSearch}
      >
        <X class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
      </button>
    </div>
  {/if}

  {#if noMatches}
    <p role="status" class="px-3 py-4 text-center text-sm text-muted-foreground">
      一致するエージェントはありません。
    </p>
  {/if}
  {#if shownWorking.length > 0}
    {@render agentList(shownWorking, false)}
  {/if}
  {#if shownSystem.length > 0}
    <h2 class="px-3 pt-3 pb-1 text-xs font-normal text-muted-foreground">システム</h2>
    {@render agentList(shownSystem, true)}
  {/if}

  {#if !mobile}
    <div class="mt-auto flex items-center gap-3 px-1 pt-2">
      <span
        class={cn(
          'grid size-8 shrink-0 place-items-center rounded-full bg-accent',
          'text-xs font-semibold text-muted-foreground',
        )}
        aria-hidden="true"
      >
        {account.name.slice(0, 1).toUpperCase()}
      </span>
      <span class="min-w-0 flex-1 truncate font-semibold">{account.name}</span>
      <Button variant="ghost" size="icon" aria-label="設定" onclick={() => onsettings?.()}>
        <Settings aria-hidden="true" strokeWidth={1.75} />
      </Button>
    </div>
  {/if}

  {#if summaries && onchanged}
    <AgentMenu
      {menu}
      agents={summaries}
      onclose={() => (menu = null)}
      {onchanged}
      onsettings={onsettings
        ? (agentId) => {
            pressedOpen = undefined
            onsettings?.(agentId)
          }
        : undefined}
      triggerId={menu ? `agent-menu-trigger-${menu.agentId}` : undefined}
    />
  {/if}
</nav>
