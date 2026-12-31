<script lang="ts">
  import Check from '@lucide/svelte/icons/check'
  import Pencil from '@lucide/svelte/icons/pencil'
  import X from '@lucide/svelte/icons/x'
  import { tick } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import { ActivityFeed, type ActivityItem } from '#entities/activity/index.js'
  import { AgentAvatar, StatusBadge } from '#entities/agent/index.js'
  import { DISPLAY_NAME_MAX_LENGTH } from '#features/manage-agent/index.js'
  import { watch } from '#shared/lib/effects/index.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button, buttonVariants } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import { Combobox, type ComboboxOption } from '#shared/ui/combobox/index.js'
  import * as Drawer from '#shared/ui/drawer/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { Loading } from '#shared/ui/loading/index.js'
  import * as SettingsList from '#shared/ui/settings-list/index.js'
  import * as Tabs from '#shared/ui/tabs/index.js'
  import { toggleTool } from '../model/capabilities.js'
  import {
    type AgentTool,
    type MemoryDrafts,
    type MemoryRevision,
    type ProfileAgent,
    type ReservationMove,
  } from '../model/profile.js'
  import AgentCapabilities from './AgentCapabilities.svelte'
  import AgentMemories from './AgentMemories.svelte'
  import UpcomingTasks from './UpcomingTasks.svelte'
  import type { MemoryView, ScheduledTaskView } from '@kodama/agents/protocol'

  let {
    agent,
    tasks,
    provider = $bindable(''),
    providers,
    model = $bindable(''),
    models,
    activity,
    memories,
    moreMemories = false,
    onmorememories,
    onrevise,
    onforget,
    memoryState = 'ready',
    onmemoryopen,
    retryMemory,
    operationsState = 'ready',
    retryOperations,
    tools = $bindable([]),
    fixedCapabilities,
    disabled = false,
    modelUnavailable = false,
    saveConflict = false,
    onresolveconflict,
    onrename,
    onmanagetask,
    onallownotices,
    onrequest,
    retrySave,
    tab = $bindable('details'),
    presentation = 'inline',
    open = $bindable(false),
    onclose,
    now = new Date(),
    class: className,
  }: {
    agent: ProfileAgent
    tasks?: readonly ScheduledTaskView[]
    provider?: string
    providers: readonly ComboboxOption[]
    model?: string
    models: readonly ComboboxOption[]
    activity: readonly ActivityItem[]
    memories?: readonly MemoryView[]
    moreMemories?: boolean
    onmorememories?: (() => void) | undefined
    onrevise?: ((revision: MemoryRevision) => Promise<boolean>) | undefined
    onforget?: ((memoryId: string) => Promise<void>) | undefined
    memoryState?: 'ready' | 'loading' | 'error'
    onmemoryopen?: () => () => void
    retryMemory?: () => void
    operationsState?: 'ready' | 'loading' | 'error' | 'unsupported'
    retryOperations?: () => void
    tools?: AgentTool[]
    fixedCapabilities?: readonly string[]
    disabled?: boolean
    modelUnavailable?: boolean
    saveConflict?: boolean
    onresolveconflict?: (keep: boolean) => void
    onrequest?: (key: string) => void
    onrename?: (displayName: string) => Promise<boolean>
    onmanagetask?: ((taskId: string, operation: ReservationMove) => Promise<void>) | undefined
    onallownotices?: (() => void) | undefined
    retrySave?: (() => void) | undefined
    tab?: 'details' | 'memory' | 'tools'
    presentation?: 'inline' | 'drawer' | 'sheet'
    open?: boolean
    onclose?: () => boolean
    now?: Date
    class?: string
  } = $props()

  const id = $props.id()
  const sheet = $derived(presentation === 'sheet')
  const tabState = $derived(
    tab === 'memory' ? memoryState : tab === 'details' ? operationsState : 'ready',
  )

  const agentId = $derived(agent.agentId)
  const viewingMemory = $derived(tab === 'memory' && (!sheet || open))
  watch(
    () => viewingMemory,
    (visible) => (visible ? onmemoryopen?.() : undefined),
  )

  let query = $derived.by(() => {
    void agentId
    return ''
  })
  let memoryDrafts = $state.raw<MemoryDrafts>({})
  let memorySearch: HTMLInputElement | null = $state(null)
  let renameInput: HTMLInputElement | null = $state(null)
  let renameButton: HTMLButtonElement | null = $state(null)
  let allTasks = $derived.by(() => {
    void agentId
    return false
  })
  let content: HTMLDivElement | undefined = $state()
  const short = new MediaQuery('(height < 34rem)')
  const compactHeader = $derived(sheet || short.current)
  const contentClass =
    'relative min-h-0 scrollbar-thin overflow-y-auto overscroll-contain px-4 pb-4'
  watch(
    () => [agentId, tab],
    () => {
      content?.scrollTo({ top: 0 })
    },
  )

  const agentDisplayName = $derived(agent.displayName)
  const visible = $derived(presentation === 'inline' || open)

  function renameFrom(from: string) {
    const started = $state<{ from: string; displayName: string; saving?: string | undefined }>({
      from,
      displayName: from,
    })
    return started
  }

  let started = $derived.by((): ReturnType<typeof renameFrom> | undefined => {
    void agentId
    void visible
    return undefined
  })
  const rename = $derived(
    started && [started.from, started.saving].includes(agentDisplayName) ? started : undefined,
  )
  const renameSaving = $derived(rename?.saving !== undefined)

  async function focusEditor(select = false): Promise<void> {
    await tick()
    const input = rename ? renameInput : memorySearch
    if (!input || (!select && input === document.activeElement)) return
    input.focus()
    if (select) input.select()
    else input.setSelectionRange(input.value.length, input.value.length)
  }

  watch(
    () => [presentation, compactHeader],
    () => {
      if (open && (rename || (tab === 'memory' && query))) void focusEditor()
    },
  )

  function startRename(): void {
    if (!onrename) return
    started = renameFrom(agentDisplayName)
    void focusEditor(true)
  }

  async function cancelRename(): Promise<void> {
    if (renameSaving) return
    started = undefined
    await tick()
    renameButton?.focus()
  }

  async function submitRename(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    const current = rename
    if (!onrename || !current || current.saving !== undefined) return
    const trimmed = current.displayName.trim()
    if (!trimmed || trimmed === agentDisplayName) return
    current.saving = trimmed
    try {
      const ok = await onrename(trimmed)
      if (ok && started === current) {
        started = undefined
        await tick()
        renameButton?.focus()
      }
    } finally {
      current.saving = undefined
    }
  }

  let providerField: Combobox | undefined = $state()
  let modelField: Combobox | undefined = $state()

  export async function chooseModel(): Promise<void> {
    tab = 'details'
    if (presentation !== 'inline') open = true
    await tick()
    // The drawer takes the focus as it opens.
    await new Promise(requestAnimationFrame)
    const field = models.some((option) => !option.disabled) ? modelField : providerField
    field?.show()
  }

  const blocked = $derived(disabled || modelUnavailable || operationsState === 'unsupported')
  const remember = $derived(tools.find((item) => item.name === 'remember'))
</script>

{#if presentation === 'inline'}
  {@render panel()}
{:else}
  <Drawer.Root bind:open direction={sheet ? 'bottom' : 'right'} autoFocus>
    <Drawer.Content
      onCloseAutoFocus={(event) => {
        if (onclose?.()) event.preventDefault()
      }}
      class={cn(
        !sheet && 'w-panel',
        sheet && operationsState !== 'unsupported' && 'h-[calc(100dvh-3rem)]',
      )}
    >
      <Drawer.Title class="sr-only">{agent.displayName} の詳細</Drawer.Title>
      {@render panel()}
    </Drawer.Content>
  </Drawer.Root>
{/if}

{#snippet close()}
  <Drawer.Close
    class={buttonVariants({
      variant: sheet ? 'ghost' : 'secondary',
      size: sheet ? 'icon' : 'icon-sm',
      class: sheet ? undefined : 'rounded-full',
    })}
    aria-label="閉じる"
  >
    <X aria-hidden="true" strokeWidth={1.75} />
  </Drawer.Close>
{/snippet}

{#snippet panel()}
  <svelte:element
    this={sheet ? 'div' : 'aside'}
    aria-label={sheet ? undefined : 'エージェントの詳細'}
    data-slot="profile-panel"
    data-sheet={sheet || undefined}
    class={cn(
      'flex min-h-0 min-w-0 flex-col gap-3',
      !sheet && 'h-full w-panel border-s bg-background pt-4',
      presentation === 'drawer' && 'w-full border-s-0',
      className,
    )}
  >
    {#snippet nameDisplay(centered: boolean)}
      {#if rename}
        <form
          class={cn('flex items-center gap-1', centered ? 'w-full justify-center px-2' : 'w-full')}
          onsubmit={submitRename}
        >
          <Input
            bind:ref={renameInput}
            bind:value={rename.displayName}
            aria-label="エージェント名"
            class="min-w-0 flex-1 text-sm pointer-coarse:text-base"
            autocomplete="off"
            maxlength={DISPLAY_NAME_MAX_LENGTH}
            readonly={renameSaving}
            onkeydown={(event) => {
              if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
                event.preventDefault()
                void cancelRename()
              }
            }}
          />
          <Button
            type="submit"
            variant="primary"
            size="icon-sm"
            class="shrink-0 rounded-full pointer-coarse:size-11"
            aria-label="名前を保存"
            disabled={
              renameSaving ||
              !rename.displayName.trim() ||
              rename.displayName.trim() === agentDisplayName
            }
          >
            <Check class="size-4" aria-hidden="true" strokeWidth={1.75} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            class="shrink-0 rounded-full pointer-coarse:size-11"
            aria-label="キャンセル"
            disabled={renameSaving}
            onclick={() => void cancelRename()}
          >
            <X class="size-4" aria-hidden="true" strokeWidth={1.75} />
          </Button>
        </form>
      {:else}
        <div class={cn('flex max-w-full items-center gap-1', centered && 'justify-center')}>
          <h2 class="type-lg min-w-0 truncate" title={agent.displayName}>{agent.displayName}</h2>
          {#if onrename}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              class="size-7 shrink-0 rounded-full text-muted-foreground hover:text-foreground"
              bind:ref={renameButton}
              aria-label={`${agent.displayName} の名前を変更`}
              onclick={startRename}
            >
              <Pencil class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
            </Button>
          {/if}
        </div>
      {/if}
    {/snippet}

    {#if compactHeader}
      <div class="mx-4 flex min-h-15 shrink-0 items-center gap-3 pt-1">
        {#if rename}
          {@render nameDisplay(false)}
        {:else}
          <AgentAvatar {...agent.avatar} size={56} />
          <div class="flex min-w-0 flex-1 flex-col items-start gap-0.5">
            {@render nameDisplay(false)}
            {#if agent.status !== 'live'}<StatusBadge status={agent.status} />{/if}
          </div>
          {#if presentation !== 'inline'}{@render close()}{/if}
        {/if}
      </div>
    {:else}
      <div class="relative mx-4 flex shrink-0 flex-col items-center gap-1.5">
        {#if presentation !== 'inline'}
          <div class="absolute inset-e-0 top-0">{@render close()}</div>
        {/if}
        <AgentAvatar {...agent.avatar} size={72} />
        {@render nameDisplay(true)}
        {#if agent.status !== 'live'}<StatusBadge status={agent.status} />{/if}
      </div>
    {/if}

    {#if operationsState === 'unsupported'}
      <div bind:this={content} class={contentClass}>
        {@render notices()}
        {@render modelSettings()}
      </div>
    {:else}
      <Tabs.Root bind:value={tab} class="min-h-0 gap-1">
        <Tabs.List aria-label="表示する内容" class="mx-4 shrink-0">
          <Tabs.Trigger value="details">詳細</Tabs.Trigger>
          {#if memories}<Tabs.Trigger value="memory">記憶</Tabs.Trigger>{/if}
          <Tabs.Trigger value="tools">できること</Tabs.Trigger>
        </Tabs.List>
        <div bind:this={content} class={contentClass}>
          {@render notices()}
          {#if tabState === 'loading'}
            <Loading
              class="px-1 pt-3"
              label="読み込んでいます…"
              onretry={() => (tab === 'memory' ? retryMemory?.() : retryOperations?.())}
            />
          {/if}
          <Tabs.Content value="details" class="gap-4">
            {#if operationsState === 'ready' || activity.length}
              <section aria-labelledby={`${id}-activity`} class="flex flex-col gap-2">
                <h3
                  id={`${id}-activity`}
                  class={cn(
                    'px-1 text-xs font-normal text-muted-foreground',
                    activity.length && 'sr-only',
                  )}
                >
                  アクティビティ
                </h3>
                {#key agentId}
                  <ActivityFeed items={activity} compact {now} {onrequest} />
                {/key}
              </section>
            {/if}
            {#if tasks && operationsState === 'ready'}
              <UpcomingTasks
                {tasks}
                {now}
                onmanage={onmanagetask}
                {onallownotices}
                bind:expanded={allTasks}
              />
            {/if}
            {@render modelSettings()}
          </Tabs.Content>

          <Tabs.Content value="memory">
            {#if remember}
              <SettingsList.Root>
                <SettingsList.SwitchRow
                  label="会話中の記憶の保存"
                  disabled={blocked}
                  bind:checked={
                    () => remember.enabled && remember.policy !== 'deny',
                    (enabled) => (tools = toggleTool(tools, 'remember', enabled))
                  }
                />
              </SettingsList.Root>
            {/if}
            {#if memories && (memoryState === 'ready' || memories.length)}
              <AgentMemories
                {memories}
                {moreMemories}
                onmore={onmorememories}
                {onrevise}
                {onforget}
                bind:query
                bind:drafts={memoryDrafts}
                bind:searchInput={memorySearch}
              />
            {/if}
          </Tabs.Content>

          <Tabs.Content value="tools" class="gap-4">
            {#if fixedCapabilities}
              <ul class="flex flex-col divide-y">
                {#each fixedCapabilities as capability (capability)}
                  <li class="px-1 py-3 text-sm">{capability}</li>
                {/each}
              </ul>
            {:else}
              <AgentCapabilities bind:tools disabled={blocked} />
            {/if}
          </Tabs.Content>
        </div>
      </Tabs.Root>
    {/if}
  </svelte:element>
{/snippet}

{#snippet notices()}
  <div role="status" class="flex flex-col gap-3 has-[>div]:pt-3">
    {#if saveConflict}
      <Callout.Root>
        <Callout.Title>設定が別の場所で更新されました</Callout.Title>
        <Callout.Description>
          自動保存を止めています。編集中の内容は残っています。
        </Callout.Description>
        <div class="col-start-2 mt-2 flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onclick={() => onresolveconflict?.(false)}>
            最新の設定に戻す
          </Button>
          <Button size="sm" onclick={() => onresolveconflict?.(true)}>自分の編集で上書き</Button>
        </div>
      </Callout.Root>
    {:else if retrySave}
      <Callout.Root variant="destructive">
        <Callout.Title>設定を自動保存できませんでした</Callout.Title>
        <div class="col-start-2 mt-2">
          <Button size="sm" variant="secondary" onclick={() => retrySave?.()}>もう一度保存</Button>
        </div>
      </Callout.Root>
    {/if}
    {#if modelUnavailable}
      <Callout.Root>
        <Callout.Title>このモデルは現在選べません</Callout.Title>
        <Callout.Description>
          {fixedCapabilities
            ? '別のモデルを選ぶまで、新しいレビューは失敗します。'
            : '別のモデルを選ぶまで、機能は変更できません。'}
        </Callout.Description>
      </Callout.Root>
    {/if}
    {#if tabState === 'error'}
      <Callout.Root variant="destructive">
        <Callout.Title>
          {tab === 'memory'
            ? '記憶を読み込めませんでした'
            : '予約と作業の進捗を読み込めませんでした'}
        </Callout.Title>
        <div class="col-start-2 mt-2">
          <Button
            size="sm"
            variant="secondary"
            onclick={() => (tab === 'memory' ? retryMemory?.() : retryOperations?.())}
          >
            再読み込み
          </Button>
        </div>
      </Callout.Root>
    {/if}
  </div>
{/snippet}

{#snippet modelSettings()}
  <SettingsList.Root heading="設定">
    <SettingsList.Row label="プロバイダー">
      <Combobox
        bind:this={providerField}
        label="プロバイダー"
        options={providers}
        variant="inline"
        {disabled}
        bind:value={provider}
      />
    </SettingsList.Row>
    <SettingsList.Row label="モデル">
      <Combobox
        bind:this={modelField}
        label="モデル"
        options={models}
        variant="inline"
        mono
        {disabled}
        bind:value={model}
      />
    </SettingsList.Row>
  </SettingsList.Root>
{/snippet}
