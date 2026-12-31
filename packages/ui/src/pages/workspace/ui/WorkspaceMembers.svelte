<script lang="ts">
  import { resolve } from '$app/paths'
  import Archive from '@lucide/svelte/icons/archive'
  import ArchiveRestore from '@lucide/svelte/icons/archive-restore'
  import Brain from '@lucide/svelte/icons/brain'
  import Pencil from '@lucide/svelte/icons/pencil'
  import Plus from '@lucide/svelte/icons/plus'
  import X from '@lucide/svelte/icons/x'
  import { AgentAvatar, agentIdentity, isListed } from '#entities/agent/index.js'
  import { MOVE_WORDS, movesOf, reportMove } from '#features/manage-agent/index.js'
  import { encodeAgentId } from '#shared/lib/agent-id-url.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button, buttonVariants } from '#shared/ui/button/index.js'
  import * as Item from '#shared/ui/item/index.js'
  import * as Select from '#shared/ui/select/index.js'
  import * as Tabs from '#shared/ui/tabs/index.js'
  import { singleMemberReplacementNeeded } from '../model/member-selection.js'
  import type { AgentSummary, WorkspaceMemberView, WorkspaceView } from '@kodama/agents/protocol'
  import type { Snippet } from 'svelte'

  type Participation = WorkspaceMemberView['participation']
  const styles = [
    { value: 'proactive', label: '積極的', hint: '関連する話題に積極的に参加します' },
    { value: 'normal', label: '通常', hint: '話題に応じて参加します' },
    { value: 'quiet', label: '控えめ', hint: '専門に近い話題を中心に参加します' },
    { value: 'mentioned', label: '指名時のみ', hint: '指名・全員宛て・返信のときだけ参加します' },
  ] as const satisfies readonly { value: Participation; label: string; hint: string }[]

  let {
    workspace,
    agents,
    mainAgentId,
    saving,
    close,
    children,
    tab = $bindable('members'),
    pendingWorkCount = 0,
    onedit,
    onmemory,
    onarchive,
    onadd,
    onremove,
    onparticipation,
    onagentchanged,
  }: {
    workspace: WorkspaceView
    agents: readonly AgentSummary[]
    mainAgentId?: string
    saving: boolean
    close?: Snippet
    children?: Snippet
    tab?: string
    pendingWorkCount?: number
    onedit: () => void
    onmemory: () => void
    onarchive: () => void
    onadd: (agentId: string) => void
    onremove: (agentId: string) => void
    onparticipation: (agentId: string, participation: Participation) => void
    onagentchanged?: ((agentId: string) => Promise<void>) | undefined
  } = $props()

  const panelId = $props.id()
  const archived = $derived(workspace.status === 'archived')
  const replace = $derived(singleMemberReplacementNeeded(workspace.members, agents))
  const candidates = $derived(
    agents.filter(
      (agent) =>
        agent.kind === 'working' &&
        agent.status === 'active' &&
        isListed(agent) &&
        !workspace.members.some((member) => member.agentId === agent.agentId),
    ),
  )
  let resuming = $state(false)

  async function resume(agent: AgentSummary, changed: (id: string) => Promise<void>) {
    resuming = true
    try {
      await reportMove(agent, 'resume', changed)
    } finally {
      resuming = false
    }
  }

  const action = 'rounded-full text-muted-foreground hover:text-foreground'
  const heading = 'flex-1 text-xs font-normal text-muted-foreground'
</script>

{#snippet memberRow(member: WorkspaceMemberView | AgentSummary, joined: boolean)}
  {const look = $derived(
    agentIdentity(
      member.agentId,
      { kind: 'working', main: member.agentId === mainAgentId },
      member.avatar,
    ),
  )}
  <Item.Root size="sm" class="gap-3 py-2 ps-3 pe-1">
    <AgentAvatar {...look} size={36} badge={false} />
    <Item.Content>
      <Item.Title class="text-base">
        {#if joined && member.status !== 'deleted'}
          <a
            href={resolve('/(workspace)/agents/[id]', { id: encodeAgentId(member.agentId) })}
            class="min-w-6 truncate hover:underline"
            aria-label={`${member.displayName} と直接話す`}
            title={`${member.displayName} と直接話す`}
          >
            {member.displayName}
          </a>
        {:else if joined}
          <span class="truncate">{member.displayName}</span>
        {:else}
          <button
            type="button"
            class="min-w-6 truncate p-0 text-start"
            disabled={saving}
            aria-label={
              replace ? `${member.displayName} に置き換える` : `${member.displayName} を追加`
            }
            onclick={() => onadd(member.agentId)}
          >
            {member.displayName}
          </button>
        {/if}
      </Item.Title>
      {#if joined && 'participation' in member && member.status === 'active' && !archived}
        {const hint = $derived(styles.find((style) => style.value === member.participation)?.hint)}
        <Select.Root
          size="sm"
          class="relative z-1 -ms-2 min-w-max self-start text-muted-foreground [&>select]:h-7 [&>select]:border-transparent [&>select]:bg-transparent [&>select]:text-xs [&>select]:picker:w-[min(18rem,90vw)] [&>select:hover]:bg-accent"
          aria-label={`${member.displayName} の参加スタイル`}
          aria-describedby={`${panelId}-${member.agentId}`}
          value={member.participation}
          disabled={saving}
          onchange={(event) => {
            const selected = styles.find((style) => style.value === event.currentTarget.value)
            if (selected) onparticipation(member.agentId, selected.value)
          }}
        >
          {#each styles as style (style.value)}
            <Select.Item
              value={style.value}
              data-hint={style.hint}
              aria-label={`${style.label}：${style.hint}`}
              class="flex-wrap gap-y-0.5 after:order-2 after:w-full after:text-xs/5 after:font-normal after:whitespace-normal after:text-muted-foreground after:content-[attr(data-hint)]"
            >
              {style.label}
            </Select.Item>
          {/each}
        </Select.Root>
        <Item.Description id={`${panelId}-${member.agentId}`} class="base-select:sr-only">
          {hint}
        </Item.Description>
      {:else if joined && member.status !== 'active'}
        <Item.Description>
          {member.status === 'paused' ? '一時停止中' : '利用不可'}
        </Item.Description>
      {/if}
    </Item.Content>
    {#if !joined}
      <span class={buttonVariants({ variant: 'ghost', size: 'icon-sm', class: action })}>
        <Plus class="size-4" aria-hidden="true" strokeWidth={1.75} />
      </span>
    {:else if !archived}
      {const summary = $derived(agents.find((agent) => agent.agentId === member.agentId))}
      <Item.Actions>
        {#if onagentchanged && summary && movesOf(summary, undefined).includes('resume')}
          <Button
            variant="secondary"
            size="sm"
            aria-label={`${member.displayName} を${MOVE_WORDS.resume}`}
            disabled={resuming}
            onclick={() => void resume(summary, onagentchanged)}
          >
            {MOVE_WORDS.resume}
          </Button>
        {/if}
        {#if workspace.members.length > 1}
          <Button
            variant="ghost"
            size="icon-sm"
            class={action}
            aria-label={`${member.displayName} を外す`}
            disabled={saving}
            onclick={() => onremove(member.agentId)}
          >
            <X class="size-4" aria-hidden="true" strokeWidth={1.75} />
          </Button>
        {/if}
      </Item.Actions>
    {/if}
  </Item.Root>
{/snippet}

<aside
  aria-label="メンバーと詳細"
  class={cn(
    'flex min-h-0 flex-col bg-background',
    !close && 'hidden w-[clamp(22rem,28vw,28rem)] shrink-0 border-s xl:flex',
  )}
>
  <Tabs.Root
    bind:value={tab}
    class="min-h-0 min-w-0 *:[[role=tabpanel]]:overflow-y-auto *:[[role=tabpanel]]:overscroll-y-contain *:[[role=tabpanel]]:px-3 *:[[role=tabpanel]]:pb-4"
  >
    <div class="mx-3 flex shrink-0 items-center justify-between gap-1 py-2">
      <Tabs.List aria-label="ワークスペースの詳細" class="min-w-0 flex-1">
        <Tabs.Trigger value="members">メンバー</Tabs.Trigger>
        <Tabs.Trigger
          value="work"
          aria-describedby={pendingWorkCount ? `${panelId}-pending` : undefined}
        >
          作業
          {#if pendingWorkCount > 0}
            <span class="font-semibold text-live tabular-nums" aria-hidden="true">
              {pendingWorkCount}
            </span>
          {/if}
        </Tabs.Trigger>
        <Tabs.Trigger value="files">資料</Tabs.Trigger>
        <Tabs.Trigger value="settings">設定</Tabs.Trigger>
      </Tabs.List>
      {#if pendingWorkCount > 0}
        <span hidden id={`${panelId}-pending`}>確認待ちの作業 {pendingWorkCount}件</span>
      {/if}
      {@render close?.()}
    </div>
    <Tabs.Content value="settings">
      <div class="flex items-center gap-0.5 ps-3 pe-1">
        <h2 class={heading}>ワークスペース</h2>
        {#if !archived}
          <Button
            variant="ghost"
            size="sm"
            class={cn(action, 'gap-1.5 px-2 text-xs')}
            aria-haspopup="dialog"
            onclick={onmemory}
          >
            <Brain class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
            記憶
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            class={action}
            aria-label="ワークスペースを編集"
            onclick={onedit}
          >
            <Pencil class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
          </Button>
        {/if}
        <Button
          variant="ghost"
          size="icon-sm"
          class={action}
          aria-label={archived ? 'ワークスペースを復元' : 'ワークスペースをアーカイブ'}
          disabled={saving}
          onclick={onarchive}
        >
          {#if archived}
            <ArchiveRestore class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
          {:else}
            <Archive class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
          {/if}
        </Button>
      </div>
      {#if workspace.instructions.trim()}
        <p class="px-3 text-sm/6 wrap-anywhere whitespace-pre-wrap text-muted-foreground">
          {workspace.instructions}
        </p>
      {/if}
      {#if archived}
        <p class="px-3 text-sm text-muted-foreground">アーカイブ済みです。履歴は読めます。</p>
      {/if}
    </Tabs.Content>
    {@render children?.()}
    <Tabs.Content value="members" class="gap-4">
      <section class="flex flex-col gap-1">
        <h2 class="sr-only">メンバー</h2>
        <Item.Group>
          {#each workspace.members as member (member.agentId)}
            {@render memberRow(member, true)}
          {/each}
        </Item.Group>
      </section>
      {#if !archived && candidates.length > 0}
        <section class="flex flex-col gap-1">
          <h2 class={cn(heading, 'px-3')}>{replace ? '置き換え' : '追加'}</h2>
          <Item.Group>
            {#each candidates as agent (agent.agentId)}
              {@render memberRow(agent, false)}
            {/each}
          </Item.Group>
        </section>
      {/if}
    </Tabs.Content>
  </Tabs.Root>
</aside>
