<script lang="ts">
  import Plus from '@lucide/svelte/icons/plus'
  import Search from '@lucide/svelte/icons/search'
  import Settings from '@lucide/svelte/icons/settings'
  import X from '@lucide/svelte/icons/x'
  import { tick } from 'svelte'
  import { AgentCreateMenu, AgentMenu, type AgentMenuTarget } from '#features/manage-agent/index.js'
  import { useMount, watch } from '#shared/lib/effects/index.js'
  import { searchKey } from '#shared/lib/search.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import { SearchInput } from '#shared/ui/search-input/index.js'
  import {
    groupAgents,
    sortAgents,
    sortWorkspaces,
    type SidebarGroup,
    type SidebarAgent,
    type SidebarView,
    type SidebarWorkspace,
  } from '../model/sidebar.js'
  import ModeSwitch from './ModeSwitch.svelte'
  import SidebarAgentRow from './SidebarAgentRow.svelte'
  import SidebarWorkspaceRow from './SidebarWorkspaceRow.svelte'
  import type { AgentSummary } from '@kodama/agents/protocol'

  let {
    agents,
    view = $bindable({ top: 0, limits: {} }),
    mainAgentId,
    currentAgentId,
    account,
    linkAgents = false,
    onselect,
    onreviews,
    onsettings,
    onclose,
    summaries,
    onchanged,
    workspaces = [],
    currentWorkspaceId,
    onselectworkspace,
    oncreateworkspace,
    ontoggleworkspacepin,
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
    onreviews?: () => void
    onsettings?: (agentId?: string) => void
    onclose?: () => void
    summaries?: readonly AgentSummary[]
    onchanged?: (agentId: string) => Promise<void>
    workspaces?: readonly SidebarWorkspace[]
    currentWorkspaceId?: string | undefined
    onselectworkspace?: ((workspaceId: string) => void) | undefined
    oncreateworkspace?: (() => void) | undefined
    ontoggleworkspacepin?: ((workspaceId: string) => void) | undefined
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
    await openSearch()
  }

  async function openSearch(): Promise<void> {
    searchOpen = true
    await tick()
    searchInput?.focus()
    searchInput?.select()
  }

  function onshortcut(event: KeyboardEvent): void {
    if (event.key.toLowerCase() !== 'k' || event.shiftKey || event.altKey) return
    if (event.ctrlKey === event.metaKey || document.querySelector('dialog[open]')) return
    event.preventDefault()
    void openSearch()
  }

  function onarrow(event: KeyboardEvent): void {
    if (!searchOpen || event.isComposing) return
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const rows = Array.from(
      results?.querySelectorAll<HTMLElement>('[data-agent-id], [data-workspace-id]') ?? [],
    )
    const at = rows.findIndex((row) => row === document.activeElement)
    if (at === -1 && document.activeElement !== searchInput) return
    event.preventDefault()
    const next = at + (event.key === 'ArrowDown' ? 1 : -1)
    if (next < 0) searchInput?.focus()
    else rows[next]?.focus()
  }

  async function closeSearch(): Promise<void> {
    query = ''
    searchOpen = false
    await tick()
    searchToggle?.focus()
  }

  const manageable = $derived(new Set(summaries?.map((agent) => agent.agentId)))
  const pageSize = 30
  const needle = $derived(searchKey(query))
  let searchLimit = $derived.by(() => {
    void needle
    void searchOpen
    return pageSize
  })

  function limitFor(id: SidebarGroup): number {
    return searchOpen ? searchLimit : (view.limits[id] ?? pageSize)
  }

  async function more(id: SidebarGroup, rows: readonly SidebarAgent[]): Promise<void> {
    const limit = limitFor(id)
    const firstNew = rows[limit]
    if (searchOpen) searchLimit += pageSize
    else view.limits[id] = limit + pageSize
    await tick()
    if (firstNew)
      results
        ?.querySelector<HTMLElement>(`[data-agent-id="${CSS.escape(firstNew.agentId)}"]`)
        ?.focus()
  }

  const main = $derived(
    agents.find((agent) => agent.kind === 'working' && agent.agentId === mainAgentId),
  )
  const otherAgents = $derived(sortAgents(agents.filter((agent) => agent !== main)))
  const shownMain = $derived(searchOpen ? undefined : main)
  const visibleRows = $derived.by(() => {
    const rows = searchOpen && main ? [main, ...otherAgents] : otherAgents
    if (!needle) return rows
    const named = rows.filter((agent) => searchKey(agent.displayName).includes(needle))
    return named.length ? named : rows.filter((agent) => searchKey(agent.latest).includes(needle))
  })
  const groups = $derived(groupAgents(visibleRows, searchOpen))
  const visibleWorkspaces = $derived(
    sortWorkspaces(workspaces).filter((workspace) => searchKey(workspace.name).includes(needle)),
  )

  function rememberPosition(): void {
    if (!searchOpen && results) view.top = results.scrollTop
  }

  watch(
    () => [needle, searchOpen],
    () => {
      const top = searchOpen ? 0 : view.top
      void tick().then(() => results?.scrollTo({ top }))
    },
  )

  let pendingSelection: string | undefined

  function cancelSelection(): void {
    pendingSelection = undefined
  }

  useMount(() => cancelSelection)

  function leaveSearch(): void {
    cancelSelection()
    query = ''
    searchOpen = false
  }

  function select(agentId: string): void {
    leaveSearch()
    onselect?.(agentId)
  }

  function selectWorkspace(workspaceId: string): void {
    leaveSearch()
    onselectworkspace?.(workspaceId)
  }

  function selectMatch(): void {
    const match = visibleRows[0]
    const workspace = visibleWorkspaces[0]
    if (!needle) return
    if (match) select(match.agentId)
    else if (workspace) selectWorkspace(workspace.workspaceId)
  }

  function losesNothing(agentId: string): boolean {
    const agent = agents.find((row) => row.agentId === agentId)
    return agent?.idle === true && !agent.awaitingReply
  }

  async function created(agent: AgentSummary, action: 'open' | 'refresh'): Promise<void> {
    if (action === 'open') pendingSelection = agent.agentId
    await onchanged?.(agent.agentId)
    if (action === 'open' && pendingSelection === agent.agentId) select(agent.agentId)
  }
</script>

<svelte:window onkeydown={onshortcut} />

<!-- svelte-ignore a11y_no_noninteractive_element_interactions (Arrow keys move between the links and buttons inside.) -->
<nav
  onkeydown={onarrow}
  aria-label="エージェントとワークスペース"
  data-slot="sidebar"
  data-mobile={mobile || undefined}
  class={cn(
    '@container/sidebar relative flex h-full min-h-0 scrollbar-thin flex-col gap-0.5 overflow-y-auto overscroll-contain',
    mobile ? 'w-full bg-background p-2' : 'w-sidebar bg-sidebar p-3',
    className,
  )}
>
  {#if onreviews && !mobile}
    <div class="mb-3 flex shrink-0"><ModeSwitch reviews={false} onswitch={onreviews} /></div>
  {/if}
  {#if mobile}
    <div class="flex items-center gap-2 px-2 pb-1">
      <h1
        class={cn(
          'flex-1 text-3xl/9 font-semibold tracking-tight @max-[14rem]/sidebar:hidden',
          onreviews && 'sr-only',
        )}
      >
        Kodama
      </h1>
      {#if onreviews}<ModeSwitch reviews={false} onswitch={onreviews} />{/if}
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
      grouped={!isMain && !searchOpen}
      suggested={searchOpen && needle !== '' && agent === visibleRows[0]}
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
      aria-label="検索"
      aria-keyshortcuts="Control+K Meta+K"
      title="検索（Ctrl / ⌘ + K）"
      aria-expanded={searchOpen}
      onclick={() => void toggleSearch()}
    >
      <Search class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
    </Button>
    <AgentCreateMenu variant="ghost-icon" oncreated={created} />
  </div>

  {#if searchOpen}
    <div class="shrink-0 px-1 pb-2">
      <SearchInput
        bind:ref={searchInput}
        bind:value={query}
        label="検索"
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
    {#each groups as group (group.id)}
      {const limit = $derived(limitFor(group.id))}
      <section aria-label={searchOpen ? '検索結果' : group.label} class="mt-3 first:mt-0">
        {#if !searchOpen}
          <h3 class="flex items-center gap-2 px-3 py-1 text-xs font-semibold text-muted-foreground">
            {group.label}
            <span class="font-normal tabular-nums">
              {group.rows.length.toLocaleString('ja-JP')}
            </span>
          </h3>
        {/if}
        <ul class="flex flex-col gap-1">
          {#each group.rows.slice(0, limit) as agent (agent.agentId)}
            <li class="relative">{@render agentRow(agent)}</li>
          {/each}
        </ul>
        {#if group.rows.length > limit}
          <Button variant="ghost" class="w-full" onclick={() => more(group.id, group.rows)}>
            さらに{Math.min(pageSize, group.rows.length - limit)}件を表示
          </Button>
        {/if}
      </section>
    {:else}
      {#if !shownMain && !(needle && visibleWorkspaces.length)}
        <p role="status" class="px-3 py-4 text-center text-sm text-muted-foreground">
          {needle
            ? '一致するエージェントやワークスペースはありません。'
            : '＋からエージェントを作成できます。'}
        </p>
      {/if}
    {/each}
    {#if oncreateworkspace || workspaces.length}
      {#if !searchOpen || visibleWorkspaces.length}
        <section aria-label="ワークスペース" class="mt-3">
          <div class="flex items-center gap-0.5 ps-3 pe-1 pb-1">
            <h2 class="flex-1 text-xs font-normal text-muted-foreground">ワークスペース</h2>
            {#if oncreateworkspace && !searchOpen}
              <Button
                variant="ghost"
                size="icon-sm"
                class="shrink-0 rounded-full text-muted-foreground hover:text-foreground pointer-coarse:size-11"
                aria-label="ワークスペースを作成"
                onclick={() => {
                  cancelSelection()
                  oncreateworkspace()
                }}
              >
                <Plus class="size-4" aria-hidden="true" strokeWidth={1.75} />
              </Button>
            {/if}
          </div>
          <ul class="flex flex-col gap-1">
            {#each visibleWorkspaces as workspace, i (workspace.workspaceId)}
              <li class="relative">
                <SidebarWorkspaceRow
                  {workspace}
                  current={workspace.workspaceId === currentWorkspaceId}
                  suggested={searchOpen && needle !== '' && i === 0 && !visibleRows.length}
                  {now}
                  linked={linkAgents}
                  onselect={() => selectWorkspace(workspace.workspaceId)}
                  onpin={
                    ontoggleworkspacepin && (() => ontoggleworkspacepin(workspace.workspaceId))
                  }
                />
              </li>
            {/each}
          </ul>
        </section>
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
    <AgentMenu
      {menu}
      {losesNothing}
      agents={summaries}
      onclose={() => (menu = null)}
      {onchanged}
      {onsettings}
    />
  {/if}
</nav>
