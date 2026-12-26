<script lang="ts">
  import { browser } from '$app/env'
  import ArrowDown from '@lucide/svelte/icons/arrow-down'
  import ChevronLeft from '@lucide/svelte/icons/chevron-left'
  import Info from '@lucide/svelte/icons/info'
  import Mail from '@lucide/svelte/icons/mail'
  import { on } from 'svelte/events'
  import { createSubscriber, MediaQuery } from 'svelte/reactivity'
  import { AgentAvatar, AgentStatusLine } from '#entities/agent/index.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import {
    Sidebar,
    type SidebarAgent,
    type SidebarView,
    type SidebarWorkspace,
  } from '#widgets/agent-sidebar/index.js'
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
    onseekhistory,
    onreading,
    onsettings,
    agentSummaries,
    onagentchanged,
    workspaces,
    onselectworkspace,
    oncreateworkspace,
    ontoggleworkspacepin,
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
      'provider' | 'model' | 'tools' | 'presentation' | 'open' | 'onclose' | 'tab' | 'now' | 'class'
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
    onreading?: (agentId: string | undefined) => void
    onland?: (id: number) => void
    onseekhistory?: () => void
    onsettings?: (agentId?: string) => void
    agentSummaries?: readonly AgentSummary[]
    onagentchanged?: (agentId: string) => Promise<void>
    workspaces?: readonly SidebarWorkspace[]
    onselectworkspace?: (workspaceId: string) => void
    oncreateworkspace?: () => void
    ontoggleworkspacepin?: (workspaceId: string) => void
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

  const conversationId = $derived(current?.agentId)
  const trackReading: Attachment<HTMLElement> = () => {
    const id = conversationId
    const update = () => onreading?.(document.hidden ? undefined : id)
    update()
    const dispose = on(document, 'visibilitychange', update)
    return () => {
      dispose()
      onreading?.(undefined)
    }
  }

  let root: HTMLElement | undefined = $state()
  let sidebarView = $state<SidebarView>({ top: 0, limits: {} })
  let list: HTMLDivElement | undefined = $state()
  let scroller: HTMLElement | undefined
  let followingLatest = $state(true)
  let resumeFollowing: (() => void) | undefined
  let followIfAtLatest: (() => void) | undefined
  let requestedMessage: HTMLElement | undefined

  function flight(item: Flight): Attachment<HTMLElement> {
    return (letter) => {
      const avatar = (agentId: string) =>
        root?.querySelector(`[data-agent-id="${agentId}"] .avatar`)?.getBoundingClientRect()
      const from = avatar(item.from)
      const to = avatar(item.to)
      const box = root?.getBoundingClientRect()
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches
      if (!from?.width || !to?.width || !box || still) {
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

  const INPUT_SCROLL_MS = 1000

  const followLatest: Attachment<HTMLElement> = (content) => {
    const viewport = content.parentElement
    if (!viewport) return
    scroller = viewport
    const readBack = Math.max(0, -viewport.scrollTop)
    viewport.classList.remove('flex', 'flex-col-reverse')
    let following = readBack <= 1
    followingLatest = following
    let followedTop = 0
    let followedHeight = 0
    let lastInput = -Infinity
    if (!following) viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight - readBack
    const publish = (value: boolean) => {
      following = value
      if (followingLatest !== value) followingLatest = value
    }
    const updatePosition = () => {
      if (!following) return
      viewport.scrollTop = viewport.scrollHeight
      followedTop = viewport.scrollTop
      followedHeight = viewport.scrollHeight
    }
    const settle = () => {
      publish(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1)
      updatePosition()
    }
    const onscroll = () => {
      if (following && viewport.scrollTop >= followedTop) return
      // Shrinking content makes the browser scroll on its own, which looks like reading back.
      const resized = viewport.scrollHeight !== followedHeight
      if (following && resized && performance.now() - lastInput > INPUT_SCROLL_MS) updatePosition()
      else settle()
    }
    const observer = new ResizeObserver(updatePosition)
    observer.observe(content)
    observer.observe(viewport)
    const stopScroll = on(viewport, 'scroll', onscroll)
    const noteInput = () => {
      lastInput = performance.now()
    }
    const stopInput = (['wheel', 'touchmove', 'pointerdown', 'keydown'] as const).map((type) =>
      on(viewport, type, noteInput, { passive: true }),
    )
    const resume = () => {
      publish(true)
      updatePosition()
    }
    resumeFollowing = resume
    followIfAtLatest = settle
    updatePosition()
    return () => {
      if (scroller === viewport) scroller = undefined
      if (resumeFollowing === resume) resumeFollowing = undefined
      if (followIfAtLatest === settle) followIfAtLatest = undefined
      stopScroll()
      for (const stop of stopInput) stop()
      observer.disconnect()
    }
  }

  function focusRequest(): boolean {
    const request = requestedMessage
    requestedMessage = undefined
    if (!request || !scroller?.contains(request)) return false
    request.scrollIntoView({
      block: request.offsetHeight > scroller.clientHeight ? 'start' : 'center',
    })
    followIfAtLatest?.()
    request.tabIndex = -1
    on(request, 'blur', () => request.removeAttribute('tabindex'), { once: true })
    request.focus({ preventScroll: true })
    return true
  }

  function showRequest(key: string): void {
    const find = () =>
      scroller?.querySelector<HTMLElement>(`[data-entry-key="${CSS.escape(key)}"]`) ?? undefined
    requestedMessage = find()
    if (!requestedMessage) {
      onseekhistory?.()
      requestedMessage = find()
    }
    if (!requestedMessage) return
    if (detailsOpen && !wide.current) detailsOpen = false
    else focusRequest()
  }

  function rememberPane(event: FocusEvent): void {
    const { target } = event
    if (phone.current || !(target instanceof Element)) return
    pane = list?.contains(target) ? 'list' : 'conversation'
    if (wide.current) detailsOpen = target.closest('[data-slot="profile-panel"]') !== null
  }

  function choose(agentId: string): void {
    currentAgentId = agentId
    pane = 'conversation'
  }
</script>

<div
  bind:this={root}
  data-slot="workspace"
  onfocusin={rememberPane}
  class={cn(
    'relative flex h-dvh overflow-hidden bg-background safe-frame',
    // The server does not know the reader's time zone.
    !browser && '[&_[data-slot=activity-feed]_h4]:invisible **:[time]:invisible',
    className,
  )}
>
  {#if !phone.current || pane === 'list'}
    <div
      bind:this={list}
      role={phone.current ? 'main' : undefined}
      class={cn('flex min-w-0 flex-1 lg:flex-none', pane === 'conversation' && 'max-lg:hidden')}
    >
      <Sidebar
        bind:view={sidebarView}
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
        {workspaces}
        {onselectworkspace}
        {oncreateworkspace}
        {ontoggleworkspacepin}
        mobile={phone.current}
        {now}
        class="shrink-0"
      />
    </div>
  {/if}

  {#if current && (!phone.current || pane === 'conversation')}
    <main
      {@attach trackReading}
      aria-label={`${current.displayName} との会話`}
      class={cn('relative flex min-w-0 flex-1 flex-col', pane === 'list' && 'max-lg:hidden')}
    >
      <header class="flex h-14 shrink-0 items-center gap-2 border-b px-2 lg:px-5 xl:hidden">
        <Button
          class="lg:hidden"
          variant="ghost"
          size="icon"
          aria-label="戻る"
          onclick={() => (pane = 'list')}
        >
          <ChevronLeft aria-hidden="true" strokeWidth={1.75} />
        </Button>
        <span class="contents" data-agent-id={current.agentId}>
          <AgentAvatar {...current.avatar} size={32} />
        </span>
        <div class="flex min-w-0 flex-1 flex-col">
          <h1 class="truncate text-base/snug font-semibold">
            {current.displayName}
          </h1>
          <p class="min-w-0 text-xs">
            <AgentStatusLine status={current.status} latest={current.latest} />
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          aria-label="詳細"
          class="rounded-full"
          aria-haspopup="dialog"
          onclick={() => (detailsOpen = true)}
        >
          <Info aria-hidden="true" strokeWidth={1.75} />
        </Button>
      </header>
      <h1 data-slot="desktop-title" class="max-xl:hidden xl:sr-only">{current.displayName}</h1>

      {#key current.agentId}
        <div class="relative min-h-0 flex-1">
          <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users must be able to scroll a transcript containing only text.) -->
          <div
            role="region"
            aria-label="会話履歴"
            tabindex="0"
            class="relative flex h-full scrollbar-thin flex-col-reverse overflow-y-auto overscroll-contain px-4 pt-4 pb-2 lg:px-10 xl:pt-12"
          >
            <div
              class="mx-auto flex min-h-full w-full max-w-conversation shrink-0 flex-col justify-end"
              {@attach followLatest}
            >
              {@render children()}
            </div>
          </div>
          {#if !followingLatest}
            <div class="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center">
              <Button
                variant="secondary"
                size="sm"
                class="pointer-events-auto rounded-full shadow-lg"
                onclick={() => resumeFollowing?.()}
              >
                <ArrowDown aria-hidden="true" />
                最新へ
              </Button>
            </div>
          {/if}
        </div>
      {/key}
      <div
        class="shrink-0 px-3 pt-1 pb-composer lg:px-10 lg:pt-4"
        onsubmit={() => resumeFollowing?.()}
      >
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

  <ProfilePanel
    {...profile}
    onrequest={showRequest}
    bind:provider
    bind:model
    bind:tools
    bind:tab
    bind:open={detailsOpen}
    presentation={phone.current ? 'sheet' : wide.current ? 'inline' : 'drawer'}
    onclose={focusRequest}
    {now}
    class={wide.current && !phone.current ? 'hidden shrink-0 xl:flex' : undefined}
  />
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
