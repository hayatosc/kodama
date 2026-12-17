<script lang="ts">
  import { resolve } from '$app/paths'
  import { Settings } from '@lucide/svelte'
  import { AgentAvatar, STATUS_WORDS, statusTextVariants } from '#entities/agent/index.js'
  import { encodeAgentId } from '#shared/lib/agent-id-url.js'
  import { cn } from '#shared/lib/utils.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import {
    formatRelativeTime,
    formatUnread,
    sortAgents,
    type SidebarAgent,
  } from '../model/sidebar.js'

  let {
    agents,
    mainAgentId,
    currentAgentId,
    account,
    linkAgents = false,
    onselect,
    onsettings,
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
    onsettings?: () => void
    mobile?: boolean
    now?: Date
    class?: string
  } = $props()

  const main = $derived(
    agents.find((agent) => agent.kind === 'working' && agent.agentId === mainAgentId),
  )
  const workingAgents = $derived(
    sortAgents(agents.filter((agent) => agent.kind === 'working' && agent !== main)),
  )
  const systemAgents = $derived(sortAgents(agents.filter((agent) => agent.kind === 'dedicated')))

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
        onclick={onsettings}
      >
        <Settings aria-hidden="true" strokeWidth={1.75} />
      </Button>
    </div>
  {/if}

  {#if main}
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
              ><span class="sr-only">未読 </span>{formatUnread(main.unread)}<span class="sr-only"
                >件</span
              ></Badge
            >
          {:else}
            <time datetime={main.latestAt} class="shrink-0 text-xs text-muted-foreground"
              >{formatRelativeTime(main.latestAt, now)}</time
            >
          {/if}
        </span>
        <span class="block truncate text-sm text-muted-foreground"
          ><span class={statusTextVariants({ status: main.status }) || undefined}
            >{STATUS_WORDS[main.status]}</span
          >
          {#if main.latest}· {main.latest}{/if}</span
        >
      </span>
    {/snippet}

    {#if linkAgents}
      <a
        href={resolve('/(workspace)/agents/[id]', { id: encodeAgentId(main.agentId) })}
        aria-current={main.agentId === currentAgentId ? 'true' : undefined}
        data-agent-id={main.agentId}
        class={cn(rowLink, 'mb-1')}
        onclick={(event) => selectFromLink(event, main.agentId)}
      >
        {@render mainBody()}
      </a>
    {:else}
      <button
        type="button"
        aria-current={main.agentId === currentAgentId ? 'true' : undefined}
        data-agent-id={main.agentId}
        class={cn(rowLink, 'mb-1')}
        onclick={() => onselect?.(main.agentId)}
      >
        {@render mainBody()}
      </button>
    {/if}
  {/if}

  {#snippet section(heading: string, list: readonly SidebarAgent[], dedicated: boolean)}
    <h2 class="px-3 pt-3 pb-1 text-xs font-normal text-muted-foreground">{heading}</h2>
    <ul class="flex flex-col gap-1">
      {#each list as agent (agent.agentId)}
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
                  ><span class="sr-only">未読 </span>{formatUnread(agent.unread)}<span
                    class="sr-only">件</span
                  ></Badge
                >
              {:else}
                <time datetime={agent.latestAt} class="shrink-0 text-xs text-muted-foreground"
                  >{formatRelativeTime(agent.latestAt, now)}</time
                >
              {/if}
            </span>
            <span class="block truncate text-sm text-muted-foreground"
              ><span class="sr-only">{STATUS_WORDS[agent.status]}: </span>{agent.latest}</span
            >
          </span>
        {/snippet}

        <li>
          {#if linkAgents}
            <a
              href={resolve('/(workspace)/agents/[id]', { id: encodeAgentId(agent.agentId) })}
              aria-current={agent.agentId === currentAgentId ? 'true' : undefined}
              data-agent-id={agent.agentId}
              class={rowLink}
              onclick={(event) => selectFromLink(event, agent.agentId)}
            >
              {@render agentBody()}
            </a>
          {:else}
            <button
              type="button"
              aria-current={agent.agentId === currentAgentId ? 'true' : undefined}
              data-agent-id={agent.agentId}
              class={rowLink}
              onclick={() => onselect?.(agent.agentId)}
            >
              {@render agentBody()}
            </button>
          {/if}
        </li>
      {/each}
    </ul>
  {/snippet}

  {#if workingAgents.length > 0}
    {@render section('エージェント', workingAgents, false)}
  {/if}
  {#if systemAgents.length > 0}
    {@render section('システム', systemAgents, true)}
  {/if}

  {#if !mobile}
    <div class="mt-auto flex items-center gap-3 px-1 pt-2">
      <span
        class={cn(
          'grid size-8 shrink-0 place-items-center rounded-full bg-accent',
          'text-xs font-semibold text-muted-foreground',
        )}
        aria-hidden="true">{account.name.slice(0, 1).toUpperCase()}</span
      >
      <span class="min-w-0 flex-1 truncate font-semibold">{account.name}</span>
      <Button variant="ghost" size="icon" aria-label="設定" onclick={onsettings}>
        <Settings aria-hidden="true" strokeWidth={1.75} />
      </Button>
    </div>
  {/if}
</nav>
