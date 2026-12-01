<script lang="ts">
  import { ChevronLeft, Info, X } from '@lucide/svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import { AgentAvatar, STATUS_WORDS, statusTextVariants } from '#entities/agent/index.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Drawer from '#shared/ui/drawer/index.js'
  import { Sidebar, type SidebarAgent } from '#widgets/agent-sidebar/index.js'
  import { ProfilePanel } from '#widgets/profile-panel/index.js'
  import type { ComponentProps, Snippet } from 'svelte'

  let {
    main,
    agents,
    system,
    account,
    currentSlug = $bindable(),
    profile,
    provider = $bindable(''),
    model = $bindable(''),
    tools = $bindable([]),
    pane = $bindable('conversation'),
    detailsOpen = $bindable(false),
    composer,
    children,
    now = new Date(),
  }: {
    /** The main agent, at the top of the list and on screen when nothing else is chosen. */
    main: SidebarAgent
    /** The other working agents. */
    agents: readonly SidebarAgent[]
    /** The dedicated agents, under 「システム」. */
    system: readonly SidebarAgent[]
    /** The signed-in user, at the bottom of the list. */
    account: { name: string }
    /** The agent on screen; choosing a row in the list sets it. Unset means the main agent. */
    currentSlug?: string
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
    /** The time the list and the activity are written against; mock data passes a fixed one. */
    now?: Date
  } = $props()

  /** Tailwind's `lg` and `xl`: below 1024px is a phone, from 1280px the details are a pane. */
  const phone = new MediaQuery('(width < 64rem)', false)
  const wide = new MediaQuery('(width >= 80rem)', true)

  let tab: 'details' | 'memory' | 'tools' = $state('details')

  const current = $derived(
    [main, ...agents, ...system].find((agent) => agent.slug === currentSlug) ?? main,
  )
  const dedicated = $derived(current.kind === 'dedicated')

  function choose(slug: string): void {
    currentSlug = slug
    pane = 'conversation'
  }
</script>

<!--
  The whole screen (design/components/Workspace, design/components/Mobile), one layout that
  changes with the width. From 1280px it is three panes: the agent list (280px), the
  conversation, and the agent's details (320px). From 1024px the details fold into a drawer that
  the info button at the top end of the conversation opens. Below 1024px one pane shows at a
  time: the list under a 「Kodama」 heading, or the conversation under an app bar with a back
  button, and the details open as a sheet from the bottom. The conversation has no header bar on
  wider screens; the list's current row and the details already say who it is with.
-->
<div data-slot="workspace" class="flex h-dvh overflow-hidden bg-background">
  {#if !phone.current}
    {@render list()}
  {:else if pane === 'list'}
    <!-- On a phone the list is the screen's main content. -->
    <main class="flex min-w-0 flex-1">{@render list()}</main>
  {/if}

  {#if !phone.current || pane === 'conversation'}
    <main aria-label={`${current.slug} との会話`} class="relative flex min-w-0 flex-1 flex-col">
      {#if phone.current}
        <header class="flex h-14 shrink-0 items-center gap-2 border-b px-2">
          <Button variant="ghost" size="icon" aria-label="戻る" onclick={() => (pane = 'list')}>
            <ChevronLeft aria-hidden="true" strokeWidth={1.75} />
          </Button>
          <AgentAvatar
            color={dedicated ? 'system' : current.avatar.color}
            pose={current.avatar.pose}
            size={32}
          />
          <div class="flex min-w-0 flex-1 flex-col">
            <h1
              class={cn(
                'truncate font-display text-base/snug font-semibold',
                dedicated && 'font-mono text-sm',
              )}
            >
              {current.slug}
            </h1>
            <p class="truncate text-xs text-muted-foreground">
              <span class={statusTextVariants({ status: current.status }) || undefined}
                >{STATUS_WORDS[current.status]}</span
              >
              · {current.latest}
            </p>
          </div>
          {@render detailsButton()}
        </header>
      {:else}
        <!-- No header bar here; the heading is for screen readers moving by headings. -->
        <h1 class="sr-only">{current.slug}</h1>
        {#if !wide.current}
          <div class="absolute inset-e-3 top-3 z-10">{@render detailsButton()}</div>
        {/if}
      {/if}

      <div class="min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-2 lg:px-10 lg:pt-12">
        <div class="mx-auto max-w-conversation">
          {@render children()}
        </div>
      </div>
      <div class="shrink-0 px-3 pt-1 pb-safe lg:px-10 lg:pt-4">
        {@render composer(phone.current)}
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
      class="shrink-0"
    />
  {:else}
    <Drawer.Root bind:open={detailsOpen}>
      <Drawer.Content
        side={phone.current ? 'bottom' : 'right'}
        aria-label={`${profile.agent.slug} の詳細`}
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
</div>

{#snippet list()}
  <Sidebar
    {main}
    {agents}
    {system}
    {account}
    currentSlug={phone.current ? undefined : current.slug}
    onselect={choose}
    mobile={phone.current}
    {now}
    class="shrink-0"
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
