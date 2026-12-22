<script lang="ts">
  import { Search, Settings, X } from '@lucide/svelte'
  import { tick } from 'svelte'
  import { AgentCreateMenu, AgentMenu, type AgentMenuTarget } from '#features/manage-agent/index.js'
  import { watch } from '#shared/lib/effects/index.js'
  import { searchKey } from '#shared/lib/search.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import { SearchInput } from '#shared/ui/search-input/index.js'
  import * as Select from '#shared/ui/select/index.js'
  import { SegmentedControl } from '#shared/ui/toggle-group/index.js'
  import { sortAgents, type SidebarAgent, type SidebarView } from '../model/sidebar.js'
  import SidebarAgentRow from './SidebarAgentRow.svelte'
  import type { AgentSummary } from '@kodama/agents/protocol'

  let {
    agents,
    view = $bindable({ filter: 'all', positions: {} }),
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
    view?: SidebarView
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

  let menu = $state<AgentMenuTarget | null>(null)
  let query = $state('')
  let searchOpen = $state(false)
  let searchInput: HTMLInputElement | null = $state(null)
  let searchToggle: HTMLButtonElement | null = $state(null)
  let results: HTMLDivElement | undefined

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

  async function closeSearch(): Promise<void> {
    query = ''
    searchOpen = false
    await tick()
    searchToggle?.focus()
  }

  const manageable = $derived(new Set(summaries?.map((agent) => agent.agentId)))
  const pageSize = 30
  let limit = $state(pageSize)
  const filter = $derived(view.filter)
  const waiting = $derived(agents.filter((agent) => agent.awaitingReply).length)
  const unread = $derived(agents.filter((agent) => (agent.unread ?? 0) > 0).length)
  const filters = $derived([
    { id: 'all', label: 'すべて' },
    { id: 'waiting', label: waiting ? '確認待ち ' + waiting : '確認待ち' },
    { id: 'unread', label: unread ? '未読 ' + unread : '未読' },
  ])

  async function more(): Promise<void> {
    const firstNew = limit
    limit += pageSize
    rememberPosition()
    await tick()
    results?.querySelectorAll<HTMLElement>('[data-agent-id]')[firstNew]?.focus()
  }

  const main = $derived(
    agents.find((agent) => agent.kind === 'working' && agent.agentId === mainAgentId),
  )
  const otherAgents = $derived(sortAgents(agents.filter((agent) => agent !== main)))
  const needle = $derived(searchKey(query))
  const browsing = $derived(!searchOpen && filter === 'all')
  const shownMain = $derived(browsing ? main : undefined)
  const visibleRows = $derived.by(() => {
    const rows = !browsing && main ? [main, ...otherAgents] : otherAgents
    const filtered = rows.filter(
      (agent) =>
        filter === 'all' || (filter === 'waiting' ? agent.awaitingReply : (agent.unread ?? 0) > 0),
    )
    if (!needle) return filtered
    const named = filtered.filter((agent) => searchKey(agent.displayName).includes(needle))
    return named.length
      ? named
      : filtered.filter((agent) => searchKey(agent.latest).includes(needle))
  })
  const noMatches = $derived(needle !== '' && visibleRows.length === 0)

  function rememberPosition(): void {
    if (!searchOpen && results) view.positions[filter] = { limit, top: results.scrollTop }
  }

  watch(
    () => [needle, filter, searchOpen],
    () => {
      const saved = searchOpen ? undefined : view.positions[filter]
      limit = saved?.limit ?? pageSize
      void tick().then(() => results?.scrollTo({ top: saved?.top ?? 0 }))
    },
  )

  function select(agentId: string): void {
    if (searchOpen) {
      query = ''
      searchOpen = false
    }
    onselect?.(agentId)
  }

  function selectMatch(): void {
    const match = visibleRows[0]
    if (needle && visibleRows.length === 1 && match) select(match.agentId)
  }

  async function created(agent: AgentSummary, action: 'open' | 'refresh'): Promise<void> {
    await onchanged?.(agent.agentId)
    if (action === 'open') {
      view.filter = 'all'
      select(agent.agentId)
    }
  }
</script>

<nav
  aria-label="エージェント"
  data-slot="sidebar"
  data-mobile={mobile || undefined}
  class={cn(
    '@container/sidebar flex h-full min-h-0 scrollbar-thin flex-col gap-0.5 overflow-y-auto overscroll-contain',
    mobile ? 'w-full bg-background p-2' : 'w-sidebar bg-sidebar p-3',
    className,
  )}
>
  {#if mobile}
    <div class="flex items-center gap-2 px-2 pb-1">
      <h1
        class="flex-1 font-display text-3xl/9 font-semibold tracking-tight @max-[14rem]/sidebar:hidden"
      >
        Kodama
      </h1>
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
          onclick={() => onclose?.()}
        >
          <X aria-hidden="true" strokeWidth={1.75} />
        </Button>
      {/if}
    </div>
  {/if}

  {#snippet agentRow(agent: SidebarAgent, isMain = false)}
    <SidebarAgentRow
      {agent}
      main={isMain}
      searching={Boolean(needle)}
      current={agent.agentId === currentAgentId}
      {mobile}
      {now}
      {linkAgents}
      menuOpen={menu?.agentId === agent.agentId}
      onselect={() => select(agent.agentId)}
      onmenu={onchanged && manageable.has(agent.agentId) ? (target) => (menu = target) : undefined}
    />
  {/snippet}

  {#if shownMain}
    <div class="relative mb-1 shrink-0">
      {@render agentRow(shownMain, true)}
    </div>
  {/if}

  <div class="flex shrink-0 items-center gap-0.5 ps-3 pe-1 pt-3 pb-1">
    <h2 class="flex-1 text-xs font-normal text-muted-foreground @max-[14rem]/sidebar:sr-only">
      エージェント
    </h2>
    <Button
      bind:ref={searchToggle}
      variant="ghost"
      size="icon-sm"
      class="shrink-0 rounded-full text-muted-foreground hover:text-foreground pointer-coarse:size-11"
      aria-label="エージェントを検索"
      aria-expanded={searchOpen}
      onclick={() => void toggleSearch()}
    >
      <Search class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
    </Button>
    <AgentCreateMenu variant="ghost-icon" oncreated={created} />
  </div>

  {#if agents.length > 1 || filter !== 'all'}
    <div class="shrink-0 pb-1 @max-[14rem]/sidebar:hidden">
      <SegmentedControl
        label="エージェントの絞り込み"
        options={filters}
        selected={filter}
        onselect={(item) => (view.filter = item.id)}
      />
    </div>
    <div class="hidden shrink-0 pb-1 @max-[14rem]/sidebar:block">
      <Select.Root aria-label="エージェントの絞り込み" bind:value={view.filter}>
        {#each filters as item (item.id)}
          <Select.Item value={item.id}>{item.label}</Select.Item>
        {/each}
      </Select.Root>
    </div>
  {/if}
  {#if searchOpen}
    <div class="shrink-0 px-1 pb-2">
      <SearchInput
        bind:ref={searchInput}
        bind:value={query}
        label="エージェントを検索"
        placeholder="名前・作業内容を検索"
        onenter={selectMatch}
        onescape={() => void closeSearch()}
      />
    </div>
  {/if}

  <div
    bind:this={results}
    onscroll={rememberPosition}
    data-slot="agent-list"
    class={cn(
      'relative min-h-14 flex-1 scrollbar-thin overflow-y-auto overscroll-contain py-1',
      mobile ? '-mx-2 px-2' : '-mx-3 px-3',
    )}
  >
    {#if noMatches}
      <p role="status" class="px-3 py-4 text-center text-sm text-muted-foreground">
        一致するエージェントはありません。
      </p>
    {:else if !visibleRows.length && !shownMain}
      <p role="status" class="px-3 py-4 text-center text-sm text-muted-foreground">
        {filter === 'waiting'
          ? '確認待ちはありません。'
          : filter === 'unread'
            ? '未読はありません。'
            : '＋からエージェントを作成できます。'}
      </p>
    {/if}
    {#if visibleRows.length}
      <ul class="flex flex-col gap-1">
        {#each visibleRows.slice(0, limit) as agent (agent.agentId)}
          <li class="relative">{@render agentRow(agent)}</li>
        {/each}
      </ul>
      {#if visibleRows.length > limit}
        <Button variant="ghost" class="w-full" onclick={more}>
          さらに{Math.min(pageSize, visibleRows.length - limit)}件を表示
        </Button>
      {/if}
    {/if}
  </div>

  {#if !mobile}
    <div class="mt-auto flex shrink-0 items-center gap-3 px-1 pt-2">
      <span
        class={cn(
          'grid size-8 shrink-0 place-items-center rounded-full bg-accent',
          'text-xs font-semibold text-muted-foreground',
        )}
        aria-hidden="true"
      >
        {account.name.slice(0, 1).toUpperCase()}
      </span>
      <span title={account.name} class="min-w-0 flex-1 truncate font-semibold">{account.name}</span>
      <Button variant="ghost" size="icon" aria-label="設定" onclick={() => onsettings?.()}>
        <Settings aria-hidden="true" strokeWidth={1.75} />
      </Button>
    </div>
  {/if}

  {#if summaries && onchanged}
    <AgentMenu {menu} agents={summaries} onclose={() => (menu = null)} {onchanged} {onsettings} />
  {/if}
</nav>
