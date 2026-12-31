<script lang="ts">
  import { resolve } from '$app/paths'
  import EllipsisVertical from '@lucide/svelte/icons/ellipsis-vertical'
  import Pin from '@lucide/svelte/icons/pin'
  import Plus from '@lucide/svelte/icons/plus'
  import Search from '@lucide/svelte/icons/search'
  import Settings from '@lucide/svelte/icons/settings'
  import UsersRound from '@lucide/svelte/icons/users-round'
  import X from '@lucide/svelte/icons/x'
  import { tick } from 'svelte'
  import { AgentAvatar, STATUS_WORDS, statusTextVariants } from '#entities/agent/index.js'
  import { AgentCreateMenu, AgentMenu } from '#features/manage-agent/index.js'
  import { encodeAgentId } from '#shared/lib/agent-id-url.js'
  import { useMount } from '#shared/lib/effects/index.js'
  import { cn } from '#shared/lib/utils.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import {
    formatRelativeTime,
    formatUnread,
    sortAgents,
    sortWorkspaces,
    type SidebarAgent,
    type SidebarWorkspace,
  } from '../model/sidebar.js'
  import ModeSwitch from './ModeSwitch.svelte'
  import type { AgentSummary } from '@kodama/agents/protocol'

  let {
    agents,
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
    currentWorkspaceId?: string
    onselectworkspace?: (workspaceId: string) => void
    oncreateworkspace?: () => void
    ontoggleworkspacepin?: (workspaceId: string) => void
    mobile?: boolean
    now?: Date
    class?: string
  } = $props()

  let menu: { agentId: string; x: number; y: number } | null = $state(null)
  let pressedOpen: string | undefined
  let query = $state('')
  let searchOpen = $state(false)
  let searchInput: HTMLInputElement | null = $state(null)
  let searchToggle: HTMLButtonElement | null = $state(null)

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

  function canManage(agentId: string): boolean {
    if (!summaries || !onchanged) return false
    return summaries.some((agent) => agent.agentId === agentId)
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
  const otherAgents = $derived(sortAgents(agents.filter((agent) => agent !== main)))
  const needle = $derived(query.trim().toLocaleLowerCase())
  const matches = (agent: SidebarAgent): boolean =>
    needle === '' ||
    [agent.displayName, agent.slug ?? ''].some((value) =>
      value.toLocaleLowerCase().includes(needle),
    )
  const shownMain = $derived(main && matches(main) ? main : undefined)
  const shownOther = $derived(otherAgents.filter(matches))
  const orderedWorkspaces = $derived(sortWorkspaces(workspaces))
  const shownWorkspaces = $derived(
    orderedWorkspaces.filter(
      (workspace) => needle === '' || workspace.name.toLocaleLowerCase().includes(needle),
    ),
  )
  const noMatches = $derived(
    needle !== '' && !shownMain && shownOther.length === 0 && shownWorkspaces.length === 0,
  )

  let pendingSelection: string | undefined

  function cancelSelection(): void {
    pendingSelection = undefined
  }

  useMount(() => cancelSelection)

  async function created(agent: AgentSummary): Promise<void> {
    pendingSelection = agent.agentId
    await onchanged?.(agent.agentId)
    if (pendingSelection === agent.agentId) selectAgent(agent.agentId)
  }

  const rowLink = cn(
    'flex w-full min-w-0 items-center gap-3 rounded-xl px-3 py-2 text-start',
    'transition-colors hover:bg-accent aria-current:bg-muted',
  )

  function selectAgent(agentId: string): void {
    cancelSelection()
    onselect?.(agentId)
  }

  function selectWorkspace(workspaceId: string): void {
    cancelSelection()
    onselectworkspace?.(workspaceId)
  }

  function workspaceMembersLabel(workspace: SidebarWorkspace): string {
    const names = workspace.members.map((member) => member.displayName)
    if (names.length === 0) return 'メンバーなし'
    if (names.length <= 2) return names.join('、')
    return `${names.slice(0, 2).join('、')} 他${names.length - 2}名`
  }

  function followLink(event: MouseEvent, select: () => void): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return
    }
    event.preventDefault()
    select()
  }
</script>

<nav
  aria-label="エージェントとワークスペース"
  data-slot="sidebar"
  data-mobile={mobile || undefined}
  class={cn(
    'relative flex h-full flex-col gap-0.5 overflow-y-auto overscroll-y-contain',
    mobile ? 'w-full bg-background p-2' : 'w-sidebar bg-sidebar p-3',
    className,
  )}
>
  {#if onreviews}
    <div class="mb-3 flex shrink-0"><ModeSwitch reviews={false} onswitch={onreviews} /></div>
  {/if}
  {#if mobile}
    <div class="flex items-center gap-2 px-2 pb-1">
      <h1 class="flex-1 text-3xl/9 font-semibold tracking-tight">Kodama</h1>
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
    {const main = $derived(shownMain)}
    {const manageable = $derived(canManage(main.agentId))}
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
              <span class="sr-only">未読</span>{formatUnread(main.unread)}<span class="sr-only">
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
          onclick={(event) => followLink(event, () => selectAgent(main.agentId))}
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
          onclick={() => selectAgent(main.agentId)}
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

  {#snippet agentList(list: readonly SidebarAgent[])}
    <ul class="flex flex-col gap-1">
      {#each list as agent (agent.agentId)}
        {const manageable = $derived(canManage(agent.agentId))}
        {#snippet agentBody()}
          <AgentAvatar
            {...agent.avatar}
            size={mobile ? 40 : 36}
            badge={agent.kind !== 'dedicated'}
          />
          <span class="min-w-0 flex-1">
            <span class="flex items-baseline gap-2">
              <span class="min-w-0 flex-1 truncate font-semibold">{agent.displayName}</span>
              {#if agent.unread === null}
                <span class="shrink-0 text-xs text-muted-foreground">未読数不明</span>
              {:else if agent.unread > 0}
                <Badge
                  class="min-w-5 justify-center self-center rounded-full bg-live px-1.5 text-primary-foreground"
                >
                  <span class="sr-only">未読</span>{formatUnread(agent.unread)}<span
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
              <span class="sr-only">{STATUS_WORDS[agent.status]}:</span>{agent.latest}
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
              onclick={(event) => followLink(event, () => selectAgent(agent.agentId))}
            >
              {@render agentBody()}
            </a>
          {:else}
            <button
              type="button"
              aria-current={agent.agentId === currentAgentId ? 'true' : undefined}
              data-agent-id={agent.agentId}
              class={cn(rowLink, manageable && 'pe-10')}
              onclick={() => selectAgent(agent.agentId)}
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
      bind:ref={searchToggle}
      variant="ghost"
      size="icon-sm"
      class="shrink-0 rounded-full text-muted-foreground hover:text-foreground"
      aria-label="検索"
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
        placeholder="検索"
        aria-label="検索"
        bind:value={query}
        onkeydown={(event) => {
          if (event.key === 'Escape') void closeSearch()
        }}
      />
      <button
        type="button"
        class="absolute inset-e-2 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 pointer-coarse:size-9"
        aria-label="検索をクリア"
        onclick={() => void closeSearch()}
      >
        <X class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
      </button>
    </div>
  {/if}

  {#if noMatches}
    <p role="status" class="px-3 py-4 text-center text-sm text-muted-foreground">
      一致するエージェントやワークスペースはありません。
    </p>
  {/if}
  {#if shownOther.length > 0}
    {@render agentList(shownOther)}
  {/if}

  <div class="flex items-center gap-0.5 ps-3 pe-1 pt-3 pb-1">
    <h2 class="flex-1 text-xs font-normal text-muted-foreground">ワークスペース</h2>
    <Button
      variant="ghost"
      size="icon-sm"
      class="shrink-0 rounded-full text-muted-foreground hover:text-foreground"
      aria-label="ワークスペースを作成"
      onclick={() => {
        cancelSelection()
        oncreateworkspace?.()
      }}
    >
      <Plus class="size-4" aria-hidden="true" strokeWidth={1.75} />
    </Button>
  </div>
  {#if shownWorkspaces.length > 0}
    <ul class="flex flex-col gap-1">
      {#each shownWorkspaces as workspace (workspace.workspaceId)}
        {#snippet workspaceBody()}
          <span
            class="grid size-9 shrink-0 place-items-center rounded-full bg-accent text-muted-foreground"
            aria-hidden="true"
          >
            <UsersRound class="size-4" strokeWidth={1.75} />
          </span>
          <span class="min-w-0 flex-1">
            <span class="flex items-baseline gap-2">
              <span class="min-w-0 flex-1 truncate font-semibold">{workspace.name}</span>
              {#if workspace.unread > 0}
                <Badge
                  class="min-w-5 justify-center self-center rounded-full bg-live px-1.5 text-primary-foreground"
                >
                  <span class="sr-only">未読</span>{formatUnread(workspace.unread)}<span
                    class="sr-only"
                  >
                    件
                  </span>
                </Badge>
              {:else}
                <time datetime={workspace.updatedAt} class="shrink-0 text-xs text-muted-foreground">
                  {formatRelativeTime(workspace.updatedAt, now)}
                </time>
              {/if}
            </span>
            <span class="block truncate text-sm text-muted-foreground">
              {workspace.status === 'archived'
                ? 'アーカイブ済み'
                : workspace.working
                  ? '返信中'
                  : workspaceMembersLabel(workspace)}
            </span>
          </span>
        {/snippet}
        <li class="flex items-center gap-0.5">
          {#if linkAgents}
            <a
              href={resolve('/(workspace)/workspaces/[workspaceId]', {
                workspaceId: workspace.workspaceId,
              })}
              aria-current={workspace.workspaceId === currentWorkspaceId ? 'true' : undefined}
              data-workspace-id={workspace.workspaceId}
              class={cn(rowLink, 'min-w-0 flex-1')}
              onclick={(event) => followLink(event, () => selectWorkspace(workspace.workspaceId))}
            >
              {@render workspaceBody()}
            </a>
          {:else}
            <button
              type="button"
              aria-current={workspace.workspaceId === currentWorkspaceId ? 'true' : undefined}
              data-workspace-id={workspace.workspaceId}
              class={cn(rowLink, 'min-w-0 flex-1')}
              onclick={() => selectWorkspace(workspace.workspaceId)}
            >
              {@render workspaceBody()}
            </button>
          {/if}
          {#if ontoggleworkspacepin}
            <Button
              variant="ghost"
              size="icon-sm"
              class="shrink-0 rounded-full text-muted-foreground"
              aria-label={
                workspace.pinned ? 'ワークスペースのピン留めを解除' : 'ワークスペースをピン留め'
              }
              aria-pressed={Boolean(workspace.pinned)}
              onclick={() => ontoggleworkspacepin(workspace.workspaceId)}
            >
              <Pin
                class={cn('size-3.5', workspace.pinned && 'fill-current')}
                aria-hidden="true"
                strokeWidth={1.75}
              />
            </Button>
          {/if}
        </li>
      {/each}
    </ul>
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
      onsettings={
        onsettings
          ? (agentId) => {
              pressedOpen = undefined
              onsettings?.(agentId)
            }
          : undefined
      }
      triggerId={menu ? `agent-menu-trigger-${menu.agentId}` : undefined}
    />
  {/if}
</nav>
