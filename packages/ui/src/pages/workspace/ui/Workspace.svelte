<script lang="ts">
  import { ArrowDown, ChevronLeft, Info, Mail, X } from '@lucide/svelte'
  import { on } from 'svelte/events'
  import { createSubscriber, MediaQuery } from 'svelte/reactivity'
  import { AgentAvatar, STATUS_WORDS, statusTextVariants } from '#entities/agent/index.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Drawer from '#shared/ui/drawer/index.js'
  import { Sidebar, type SidebarAgent } from '#widgets/agent-sidebar/index.js'
  import { ProfilePanel } from '#widgets/profile-panel/index.js'
  import type { Flight } from '../model/live.svelte.js'
  import type { ComponentProps, Snippet } from 'svelte'
  import type { Attachment } from 'svelte/attachments'

  let {
    agents,
    mainAgentId,
    account,
    currentAgentId = $bindable(),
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
    now: fixedNow,
    class: className,
  }: {
    /** Every agent `AgentService.listAgents` returns, with what the screen shows about it now. */
    agents: readonly SidebarAgent[]
    /** The working agent the operator picked as main, a UI setting; the registry has none. */
    mainAgentId?: string
    /** The signed-in operator, at the bottom of the list. */
    account: { name: string }
    /**
     * The agent on screen; choosing a row in the list sets it. Unset means the main agent, or the
     * first working agent without one.
     */
    currentAgentId?: string
    /** The agent on screen as the right pane, or the details sheet, shows it. */
    profile: Omit<
      ComponentProps<typeof ProfilePanel>,
      'provider' | 'model' | 'tools' | 'sheet' | 'close' | 'tab' | 'now' | 'class'
    >
    /**
     * The details' editable settings. They live here, not in the panel, because the panel is
     * rebuilt when the width moves it between the pane, the drawer, and the sheet.
     */
    provider?: string
    model?: string
    tools?: ComponentProps<typeof ProfilePanel>['tools']
    /** Below 1024px only one pane shows: the agent list or the conversation. */
    pane?: 'list' | 'conversation'
    /** Whether the details drawer (sheet on a phone) is open; from 1280px it is a pane instead. */
    detailsOpen?: boolean
    /** The Composer, told whether it sits on a phone. */
    composer: Snippet<[mobile: boolean]>
    /** The conversation, which scrolls above the Composer. */
    children: Snippet
    /**
     * The operator is typing while the agent runs: its bird listens, peering over the Composer.
     */
    peek?: boolean
    /** Letters in the air between agents' avatars, for `contact_agent`. */
    flights?: readonly Flight[]
    /** A letter arrived, or had nowhere on screen to fly. */
    onland?: (id: number) => void
    /** The list's settings button, as to open the settings dialog. */
    onsettings?: () => void
    /** The time the list and the activity are written against; mock data passes a fixed one. */
    now?: Date
    /** Classes for the root; it fills the viewport's height (`h-dvh`) unless told otherwise. */
    class?: string
  } = $props()

  /** Tailwind's `lg` and `xl`: below 1024px is a phone, from 1280px the details are a pane. */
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
  /** False once the operator scrolls up, until they return to the latest turn. */
  let followingLatest = $state(true)

  /**
   * Flies a letter from one agent's avatar to another's on an arc, with the Web Animations API.
   * Without both avatars on screen, or under reduced motion, it lands at once.
   */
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

  /** Keep late snapshots and growing replies in view until the operator scrolls away. */
  const followLatest: Attachment<HTMLElement> = (content) => {
    const viewport = content.parentElement
    if (!viewport) return
    scroller = viewport
    let following = true
    followingLatest = true
    let followedTop = 0
    const publish = (value: boolean) => {
      following = value
      if (followingLatest !== value) followingLatest = value
    }
    const updatePosition = () => {
      if (!following) return
      viewport.scrollTop = viewport.scrollHeight
      followedTop = viewport.scrollTop
    }
    // Hidden until the snapshot is in place and scrolled, so the list does not jump into view.
    const reveal = () => {
      updatePosition()
      const ready =
        content.querySelector('[data-loaded="true"]') ??
        content.querySelector('[data-slot="callout"]')
      if (ready) content.classList.remove('invisible')
    }
    const onscroll = () => {
      // Our scroll event may arrive after more content, but before its resize notification.
      if (following && viewport.scrollTop === followedTop) return
      // scrollTop can be fractional while the other two measurements are integers.
      publish(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1)
    }
    const observer = new ResizeObserver(reveal)
    observer.observe(content)
    observer.observe(viewport)
    const mutations = new MutationObserver(reveal)
    mutations.observe(content, {
      subtree: true,
      attributes: true,
      attributeFilter: ['data-loaded'],
    })
    const stopScroll = on(viewport, 'scroll', onscroll)
    const giveUp = setTimeout(() => content.classList.remove('invisible'), 8000)
    reveal()
    return () => {
      clearTimeout(giveUp)
      if (scroller === viewport) scroller = undefined
      stopScroll()
      observer.disconnect()
      mutations.disconnect()
    }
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

<!--
  The whole screen, one layout that
  changes with the width. From 1280px it is three panes: the agent list (280px), the
  conversation, and the agent's details (320px). From 1024px the details fold into a drawer that
  the info button at the top end of the conversation opens. Below 1024px one pane shows at a
  time: the list under a 「Kodama」 heading, or the conversation under an app bar with a back
  button, and the details open as a sheet from the bottom. The conversation has no header bar on
  wider screens; the list's current row and the details already say who it is with.
-->
<div
  bind:this={root}
  data-slot="workspace"
  class={cn('relative flex h-dvh overflow-hidden bg-background', className)}
>
  {#if !phone.current}
    <!-- `hidden lg:flex`: the server paints the wide layout, and the stylesheet hides this pane below `lg` before hydration reads the viewport. -->
    {@render list('hidden shrink-0 lg:flex')}
  {:else if pane === 'list'}
    <!-- On a phone the list is the screen's main content. -->
    <main class="flex min-w-0 flex-1">{@render list('shrink-0')}</main>
  {/if}

  {#if current && (!phone.current || pane === 'conversation')}
    <main
      aria-label={`${current.displayName} との会話`}
      class="relative flex min-w-0 flex-1 flex-col"
    >
      <!--
        In the document at every width, and shown with CSS, so the first paint matches the
        viewport before hydration learns it. From `lg` the header is hidden; the title below
        stays for screen readers there and is hidden below `lg`.
      -->
      <header class="flex h-14 shrink-0 items-center gap-2 border-b px-2 lg:hidden">
        <Button variant="ghost" size="icon" aria-label="戻る" onclick={() => (pane = 'list')}>
          <ChevronLeft aria-hidden="true" strokeWidth={1.75} />
        </Button>
        <span class="contents" data-agent-id={current.agentId}>
          <AgentAvatar {...current.avatar} size={32} />
        </span>
        <div class="flex min-w-0 flex-1 flex-col">
          <h1 class="truncate font-display text-base/snug font-semibold">
            {current.displayName}
          </h1>
          <p class="truncate text-xs text-muted-foreground">
            <span class={statusTextVariants({ status: current.status }) || undefined}
              >{STATUS_WORDS[current.status]}</span
            >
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
            class="h-full overflow-y-auto px-4 pt-4 pb-2 lg:px-10 lg:pt-12"
          >
            <!-- At least the pane tall, so a short conversation sits on the composer instead of the top. -->
            <div
              class="invisible mx-auto flex min-h-full max-w-conversation flex-col justify-end"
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
          <!-- Behind the Composer, so only its head clears the top edge. -->
          <span
            aria-hidden="true"
            class={cn(
              'pointer-events-none absolute inset-e-16 top-0 z-0 transition-[translate,opacity] duration-300 ease-out motion-reduce:transition-none',
              peek ? '-translate-y-7 opacity-100' : 'translate-y-2 opacity-0',
            )}
          >
            <AgentAvatar color={current.avatar.color} pose="listen" size={36} badge={false} />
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
    onselect={choose}
    {onsettings}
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
