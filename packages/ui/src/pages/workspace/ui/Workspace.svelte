<script lang="ts">
  import ArrowDown from '@lucide/svelte/icons/arrow-down'
  import ChevronLeft from '@lucide/svelte/icons/chevron-left'
  import Info from '@lucide/svelte/icons/info'
  import Mail from '@lucide/svelte/icons/mail'
  import X from '@lucide/svelte/icons/x'
  import { flushSync } from 'svelte'
  import { on } from 'svelte/events'
  import { createSubscriber, MediaQuery } from 'svelte/reactivity'
  import { AgentAvatar, STATUS_WORDS, statusTextVariants } from '#entities/agent/index.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Drawer from '#shared/ui/drawer/index.js'
  import { Sidebar, type SidebarAgent } from '#widgets/agent-sidebar/index.js'
  import { ProfilePanel } from '#widgets/profile-panel/index.js'
  import type { Flight } from '../model/live.svelte.js'
  import type { AgentSummary } from '@kodama/agents/protocol'
  import type { ComponentProps, Snippet } from 'svelte'
  import type { Attachment } from 'svelte/attachments'

  let {
    agents,
    mainAgentId,
    account,
    currentAgentId = $bindable(),
    linkAgents = false,
    profile,
    provider = $bindable(''),
    model = $bindable(''),
    tools = $bindable([]),
    pane = $bindable('conversation'),
    detailsOpen = $bindable(false),
    composer,
    children,
    peek = false,
    flights = [],
    onland,
    onsettings,
    agentSummaries,
    onagentchanged,
    now: fixedNow,
    class: className,
  }: {
    agents: readonly SidebarAgent[]
    mainAgentId?: string
    account: { name: string }
    currentAgentId?: string
    linkAgents?: boolean
    profile: Omit<
      ComponentProps<typeof ProfilePanel>,
      'provider' | 'model' | 'tools' | 'sheet' | 'close' | 'tab' | 'now' | 'class'
    >
    provider?: string
    model?: string
    tools?: ComponentProps<typeof ProfilePanel>['tools']
    pane?: 'list' | 'conversation'
    detailsOpen?: boolean
    composer: Snippet<[mobile: boolean]>
    children: Snippet
    peek?: boolean
    flights?: readonly Flight[]
    onland?: (id: number) => void
    onsettings?: (agentId?: string) => void
    agentSummaries?: readonly AgentSummary[]
    onagentchanged?: (agentId: string) => Promise<void>
    now?: Date
    class?: string
  } = $props()

  const phone = new MediaQuery('(width < 64rem)', false)
  const wide = new MediaQuery('(width >= 80rem)', true)

  const subscribeMinute = createSubscriber((update) => {
    const minute = 60_000
    let timer: ReturnType<typeof setTimeout>
    function schedule(): void {
      timer = setTimeout(
        () => {
          update()
          schedule()
        },
        minute - (Date.now() % minute),
      )
    }
    schedule()
    return () => clearTimeout(timer)
  })
  const now = $derived.by(() => {
    if (fixedNow !== undefined) return fixedNow
    subscribeMinute()
    return new Date()
  })

  let tab: 'details' | 'memory' | 'tools' = $state('details')

  const current = $derived(
    agents.find((agent) => agent.agentId === currentAgentId) ??
      agents.find((agent) => agent.agentId === mainAgentId) ??
      agents.find((agent) => agent.kind === 'working'),
  )

  let root: HTMLElement | undefined = $state()
  let scroller: HTMLElement | undefined
  let followingLatest = $state(true)

  function flight(item: Flight): Attachment<HTMLElement> {
    return (letter) => {
      const avatar = (agentId: string) =>
        root?.querySelector(`[data-agent-id="${agentId}"] .avatar`)?.getBoundingClientRect()
      const from = avatar(item.from)
      const to = avatar(item.to)
      const box = root?.getBoundingClientRect()
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches
      if (!from || !to || !box || still) {
        onland?.(item.id)
        return
      }
      const point = (rect: DOMRect) => ({
        x: rect.left - box.left + rect.width / 2 - 10,
        y: rect.top - box.top + rect.height / 2 - 10,
      })
      const [a, b] = [point(from), point(to)]
      const lift = Math.min(60, Math.abs(b.y - a.y) / 2 + 24)
      const animation = letter.animate(
        [
          { transform: `translate(${a.x}px, ${a.y}px) scale(0.6)` },
          {
            transform: `translate(${(a.x + b.x) / 2 + 40}px, ${Math.min(a.y, b.y) - lift}px) scale(1.1) rotate(-12deg)`,
          },
          { transform: `translate(${b.x}px, ${b.y}px) scale(0.6)` },
        ],
        { duration: 900, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' },
      )
      animation.finished.then(() => onland?.(item.id)).catch(() => {})
      return () => animation.cancel()
    }
  }

  const followLatest: Attachment<HTMLElement> = (content) => {
    const viewport = content.parentElement
    if (!viewport) return
    scroller = viewport
    const readBack = Math.max(0, -viewport.scrollTop)
    viewport.classList.remove('flex', 'flex-col-reverse')
    let following = readBack <= 1
    followingLatest = following
    let followedTop = 0
    if (!following) viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight - readBack
    const publish = (value: boolean) => {
      following = value
      if (followingLatest !== value) followingLatest = value
    }
    const updatePosition = () => {
      if (!following) return
      viewport.scrollTop = viewport.scrollHeight
      followedTop = viewport.scrollTop
    }
    const onscroll = () => {
      if (following && viewport.scrollTop >= followedTop) {
        updatePosition()
        return
      }
      publish(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1)
    }
    const observer = new ResizeObserver(updatePosition)
    observer.observe(content)
    observer.observe(viewport)
    const firstLayout = new MutationObserver(updatePosition)
    firstLayout.observe(content, {
      attributeFilter: ['data-rendered', 'data-loaded'],
      subtree: true,
    })
    const stopScroll = on(viewport, 'scroll', onscroll)
    const giveUp = setTimeout(() => content.classList.remove('invisible'), 8000)
    updatePosition()
    return () => {
      clearTimeout(giveUp)
      if (scroller === viewport) scroller = undefined
      stopScroll()
      firstLayout.disconnect()
      observer.disconnect()
    }
  }

  export function insertAbove(insert: () => void): void {
    const viewport = scroller
    if (!viewport || followingLatest) {
      insert()
      return
    }
    const fromEnd = viewport.scrollHeight - viewport.scrollTop
    // Browsers that anchor the scroll position would otherwise move it a second time.
    viewport.style.overflowAnchor = 'none'
    flushSync(insert)
    viewport.scrollTop = viewport.scrollHeight - fromEnd
    viewport.style.overflowAnchor = ''
  }

  function jumpToLatest(): void {
    const viewport = scroller
    if (!viewport) return
    viewport.scrollTop = viewport.scrollHeight
    followingLatest = true
  }

  function choose(agentId: string): void {
    currentAgentId = agentId
    pane = 'conversation'
  }
</script>

<div
  bind:this={root}
  data-slot="workspace"
  class={cn('relative flex h-dvh overflow-hidden bg-background', className)}
>
  {#if !phone.current}
    {@render list('hidden shrink-0 lg:flex')}
  {:else if pane === 'list'}
    <main class="flex min-w-0 flex-1">{@render list('shrink-0')}</main>
  {/if}

  {#if current && (!phone.current || pane === 'conversation')}
    <main
      aria-label={`${current.displayName} との会話`}
      class="relative flex min-w-0 flex-1 flex-col"
    >
      <header class="flex h-14 shrink-0 items-center gap-2 border-b px-2 lg:hidden">
        <Button variant="ghost" size="icon" aria-label="戻る" onclick={() => (pane = 'list')}>
          <ChevronLeft aria-hidden="true" strokeWidth={1.75} />
        </Button>
        <span class="contents" data-agent-id={current.agentId}>
          <AgentAvatar {...current.avatar} size={32} />
        </span>
        <div class="flex min-w-0 flex-1 flex-col">
          <h1 class="truncate text-base/snug font-semibold">
            {current.displayName}
          </h1>
          <p class="truncate text-xs text-muted-foreground">
            <span class={statusTextVariants({ status: current.status }) || undefined}>
              {STATUS_WORDS[current.status]}
            </span>
            {#if current.latest}· {current.latest}{/if}
          </p>
        </div>
        {@render detailsButton()}
      </header>
      <h1 data-slot="desktop-title" class="max-lg:hidden lg:sr-only">{current.displayName}</h1>
      <div class="absolute inset-e-3 top-3 z-10 hidden lg:block xl:hidden">
        {@render detailsButton()}
      </div>

      {#key current.agentId}
        <div class="relative min-h-0 flex-1">
          <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users must be able to scroll a transcript containing only text.) -->
          <div
            role="region"
            aria-label="会話履歴"
            tabindex="0"
            class="flex h-full flex-col-reverse overflow-y-auto px-4 pt-4 pb-2 lg:px-10 lg:pt-12"
          >
            <div
              class="invisible mx-auto flex min-h-full w-full max-w-conversation shrink-0 flex-col justify-end has-data-[rendered=true]:visible has-data-[slot=callout]:visible"
              {@attach followLatest}
            >
              {@render children()}
            </div>
          </div>
          {#if !followingLatest}
            <div class="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center">
              <Button
                size="sm"
                class="pointer-events-auto rounded-full shadow-lg"
                onclick={jumpToLatest}
              >
                <ArrowDown aria-hidden="true" />
                最新へ
              </Button>
            </div>
          {/if}
        </div>
      {/key}
      <div class="shrink-0 px-3 pt-1 pb-safe lg:px-10 lg:pt-4">
        <div class="relative mx-auto w-full max-w-composer">
          <span
            aria-hidden="true"
            class={cn(
              'pointer-events-none absolute inset-e-16 top-0 z-0 transition-[translate,opacity] duration-300 ease-out motion-reduce:transition-none',
              peek ? '-translate-y-7 opacity-100' : 'translate-y-2 opacity-0',
            )}
          >
            <AgentAvatar
              color={current.avatar.color}
              plumage={current.avatar.plumage}
              accessory={current.avatar.accessory}
              pose="listen"
              size={36}
              badge={false}
            />
          </span>
          {@render composer(phone.current)}
        </div>
      </div>
    </main>
  {/if}

  {#if wide.current && !phone.current}
    <ProfilePanel
      {...profile}
      bind:provider
      bind:model
      bind:tools
      bind:tab
      {now}
      class="hidden shrink-0 xl:flex"
    />
  {:else}
    <Drawer.Root bind:open={detailsOpen}>
      <Drawer.Content
        side={phone.current ? 'bottom' : 'right'}
        aria-label={`${profile.agent.displayName} の詳細`}
        showCloseButton={false}
        class={cn(phone.current ? 'rounded-t-3xl px-4 pt-2 open:gap-2' : 'w-panel p-0')}
      >
        {#if phone.current}
          <div class="mx-auto h-1 w-9 shrink-0 rounded-full bg-input" aria-hidden="true"></div>
        {/if}
        <ProfilePanel
          {...profile}
          bind:provider
          bind:model
          bind:tools
          bind:tab
          {now}
          sheet={phone.current}
          class={phone.current ? undefined : 'w-full border-s-0'}
        >
          {#snippet close()}
            <Drawer.Close
              variant={phone.current ? 'ghost' : 'secondary'}
              size={phone.current ? 'icon' : 'icon-sm'}
              class={phone.current ? undefined : 'rounded-full'}
              aria-label="閉じる"
            >
              <X aria-hidden="true" strokeWidth={1.75} />
            </Drawer.Close>
          {/snippet}
        </ProfilePanel>
      </Drawer.Content>
    </Drawer.Root>
  {/if}
  {#each flights as item (item.id)}
    <span
      aria-hidden="true"
      class="pointer-events-none absolute inset-s-0 top-0 z-20 grid size-5 place-items-center rounded-sm bg-background text-foreground shadow-sm"
      {@attach flight(item)}
    >
      <Mail class="size-4" strokeWidth={1.75} />
    </span>
  {/each}
</div>

{#snippet list(paneClass: string)}
  <Sidebar
    {agents}
    {mainAgentId}
    {account}
    currentAgentId={current?.agentId}
    {linkAgents}
    onselect={choose}
    {onsettings}
    onclose={phone.current ? () => (pane = 'conversation') : undefined}
    summaries={agentSummaries}
    onchanged={onagentchanged}
    mobile={phone.current}
    {now}
    class={paneClass}
  />
{/snippet}

{#snippet detailsButton()}
  <Button
    variant="ghost"
    size="icon"
    aria-label="詳細"
    aria-haspopup="dialog"
    onclick={() => (detailsOpen = true)}
  >
    <Info aria-hidden="true" strokeWidth={1.75} />
  </Button>
{/snippet}
