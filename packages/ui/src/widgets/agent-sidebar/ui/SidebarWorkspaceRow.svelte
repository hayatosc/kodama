<script lang="ts">
  import { resolve } from '$app/paths'
  import Pin from '@lucide/svelte/icons/pin'
  import UsersRound from '@lucide/svelte/icons/users-round'
  import { followLink } from '#shared/lib/follow-link.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import { workspaceDetail, type SidebarWorkspace } from '../model/sidebar.js'
  import SidebarRowMeta from './SidebarRowMeta.svelte'

  let {
    workspace,
    current,
    suggested = false,
    now,
    linked,
    onselect,
    onpin,
  }: {
    workspace: SidebarWorkspace
    current: boolean
    suggested?: boolean
    now: Date
    linked: boolean
    onselect: () => void
    onpin?: (() => void) | undefined
  } = $props()

  const rowClass = $derived(
    cn(
      'flex w-full min-w-0 items-center gap-3 rounded-xl px-3 py-2 text-start',
      '@max-[14rem]/sidebar:gap-1 @max-[14rem]/sidebar:ps-1',
      'transition-colors hover:bg-accent aria-current:bg-muted',
      onpin && 'pe-10 pointer-coarse:pe-11',
      suggested && 'bg-accent',
    ),
  )
</script>

{#snippet body()}
  <span
    class="grid size-9 shrink-0 place-items-center rounded-full bg-accent text-muted-foreground @max-[14rem]/sidebar:hidden"
    aria-hidden="true"
  >
    <UsersRound class="size-4" strokeWidth={1.75} />
  </span>
  <span class="min-w-0 flex-1">
    <span class="flex items-center gap-2">
      <span class="min-w-0 flex-1 truncate font-semibold" title={workspace.name}>
        {workspace.name}
      </span>
      <SidebarRowMeta unread={workspace.unread} at={workspace.updatedAt} {now} />
    </span>
    <span class="block truncate text-sm text-muted-foreground">
      {#if workspace.awaitingReply}
        <span class="font-semibold text-live">確認待ち</span>
        ·
      {/if}
      {workspaceDetail(workspace)}
    </span>
  </span>
{/snippet}

{#if linked}
  <a
    href={resolve('/(workspace)/workspaces/[workspaceId]', { workspaceId: workspace.workspaceId })}
    aria-current={current ? 'true' : undefined}
    data-workspace-id={workspace.workspaceId}
    class={rowClass}
    onclick={(event) => followLink(event, onselect)}
  >
    {@render body()}
  </a>
{:else}
  <button
    type="button"
    aria-current={current ? 'true' : undefined}
    data-workspace-id={workspace.workspaceId}
    class={rowClass}
    onclick={onselect}
  >
    {@render body()}
  </button>
{/if}
{#if onpin}
  <Button
    variant="ghost"
    size="icon-sm"
    class="absolute inset-e-1.5 top-1/2 -translate-y-1/2 rounded-full text-muted-foreground pointer-coarse:inset-e-0.5"
    aria-label={workspace.pinned ? 'ワークスペースのピン留めを解除' : 'ワークスペースをピン留め'}
    aria-pressed={Boolean(workspace.pinned)}
    onclick={onpin}
  >
    <Pin
      class={cn('size-3.5', workspace.pinned && 'fill-current')}
      aria-hidden="true"
      strokeWidth={1.75}
    />
  </Button>
{/if}
