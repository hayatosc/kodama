<script lang="ts">
  import Check from '@lucide/svelte/icons/check'
  import Pencil from '@lucide/svelte/icons/pencil'
  import Search from '@lucide/svelte/icons/search'
  import X from '@lucide/svelte/icons/x'
  import { tick } from 'svelte'
  import { ActivityFeed, type ActivityItem } from '#entities/activity/index.js'
  import { AgentAvatar, StatusBadge } from '#entities/agent/index.js'
  import { DISPLAY_NAME_MAX_LENGTH } from '#features/manage-agent/index.js'
  import { cn } from '#shared/lib/utils.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import { Combobox, type ComboboxOption } from '#shared/ui/combobox/index.js'
  import * as InputGroup from '#shared/ui/input-group/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import * as RadioGroup from '#shared/ui/radio-group/index.js'
  import * as SettingsList from '#shared/ui/settings-list/index.js'
  import { Switch } from '#shared/ui/switch/index.js'
  import * as Tabs from '#shared/ui/tabs/index.js'
  import {
    capabilityRows,
    confirmation,
    CONFIRMATIONS,
    setConfirmation,
    toggleCapability,
  } from '../model/capabilities.js'
  import {
    MEMORY_KIND_WORDS,
    MEMORY_ORIGIN_WORDS,
    currentTasks,
    filterMemories,
    formatMemoryDate,
    formatNextRun,
    formatRule,
    nextRun,
    taskLabel,
    type AgentTool,
    type ProfileAgent,
  } from '../model/profile.js'
  import type { MemoryView, ScheduledTaskView } from '@kodama/agents/protocol'
  import type { Snippet } from 'svelte'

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
    operationsState = 'ready',
    retryOperations,
    tools = $bindable([]),
    fixedCapabilities,
    disabled = false,
    modelUnavailable = false,
    saveConflict = false,
    onresolveconflict,
    onrename,
    retrySave,
    tab = $bindable('details'),
    sheet = false,
    close,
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
    operationsState?: 'ready' | 'loading' | 'error' | 'unsupported'
    retryOperations?: () => void
    tools?: AgentTool[]
    fixedCapabilities?: readonly string[]
    disabled?: boolean
    modelUnavailable?: boolean
    saveConflict?: boolean
    onresolveconflict?: (keep: boolean) => void
    onrename?: (displayName: string) => Promise<boolean>
    retrySave?: (() => void) | undefined
    tab?: 'details' | 'memory' | 'tools'
    sheet?: boolean
    close?: Snippet
    now?: Date
    class?: string
  } = $props()

  const id = $props.id()

  let query = $state('')
  let renameInput: HTMLInputElement | null = $state(null)

  const agentDisplayName = $derived(agent.displayName)
  const agentIdentityKey = $derived(`${agent.slug ?? ''}\u0000${agent.displayName}`)

  function startedRename(displayName: string) {
    const started = $state({ displayName, saving: false })
    return started
  }

  let rename = $derived.by((): ReturnType<typeof startedRename> | undefined => {
    void agentIdentityKey
    return undefined
  })

  async function startRename(): Promise<void> {
    if (!onrename) return
    rename = startedRename(agentDisplayName)
    await tick()
    renameInput?.focus()
    renameInput?.select()
  }

  function cancelRename(): void {
    rename = undefined
  }

  async function submitRename(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    const current = rename
    if (!onrename || !current || current.saving) return
    const trimmed = current.displayName.trim()
    if (!trimmed || trimmed === agentDisplayName) {
      rename = undefined
      return
    }
    current.saving = true
    try {
      const ok = await onrename(trimmed)
      if (ok && rename === current) rename = undefined
    } finally {
      current.saving = false
    }
  }

  const shownMemories = $derived(filterMemories(memories ?? [], query))
  const shownTasks = $derived(currentTasks(tasks ?? []))
  const next = $derived(nextRun(tasks ?? []))
  const blocked = $derived(disabled || modelUnavailable || operationsState === 'unsupported')
  const capabilities = $derived(capabilityRows(tools))
  const policy = $derived(confirmation(tools))
  const remember = $derived(tools.find((item) => item.name === 'remember'))
  const registration = $derived(tools.find((item) => item.name === 'mcp_registration'))
  const assignments = $derived(tools.filter((item) => item.external))
</script>

<svelte:element
  this={sheet ? 'div' : 'aside'}
  aria-label={sheet ? undefined : 'エージェントの詳細'}
  data-slot="profile-panel"
  data-sheet={sheet || undefined}
  class={cn(
    'flex flex-col',
    sheet ? 'gap-3' : 'h-full w-panel gap-4 overflow-y-auto border-s bg-background p-4',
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
          class="h-8 min-w-0 flex-1 text-sm"
          maxlength={DISPLAY_NAME_MAX_LENGTH}
          readonly={rename.saving}
          onkeydown={(event) => {
            if (event.key === 'Escape') cancelRename()
          }}
        />
        <Button
          type="submit"
          variant="ghost"
          size="icon-sm"
          class="shrink-0 rounded-full"
          aria-label="名前を保存"
          disabled={rename.saving || rename.displayName.trim() === ''}
        >
          <Check class="size-4" aria-hidden="true" strokeWidth={1.75} />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          class="shrink-0 rounded-full"
          aria-label="キャンセル"
          disabled={rename.saving}
          onclick={cancelRename}
        >
          <X class="size-4" aria-hidden="true" strokeWidth={1.75} />
        </Button>
      </form>
    {:else}
      <div class={cn('flex max-w-full items-center gap-1', centered && 'justify-center')}>
        <h2 class="type-lg min-w-0 truncate">{agent.displayName}</h2>
        {#if onrename}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            class="size-7 shrink-0 rounded-full text-muted-foreground hover:text-foreground"
            aria-label={`${agent.displayName} の名前を変更`}
            onclick={() => void startRename()}
          >
            <Pencil class="size-3.5" aria-hidden="true" strokeWidth={1.75} />
          </Button>
        {/if}
      </div>
    {/if}
  {/snippet}

  {#if sheet}
    <div class="flex items-center gap-3 pt-1">
      <AgentAvatar {...agent.avatar} size={56} />
      <div class="flex min-w-0 flex-1 flex-col items-start gap-0.5">
        {@render nameDisplay(false)}
        <StatusBadge status={agent.status} />
      </div>
      {@render close?.()}
    </div>
  {:else}
    <div class="flex items-center justify-end gap-2">
      {@render close?.()}
    </div>

    <div class="flex flex-col items-center gap-2 pt-4">
      <AgentAvatar {...agent.avatar} size={72} />
      {@render nameDisplay(true)}
      <StatusBadge status={agent.status} />
    </div>
  {/if}

  <div role="status" class="flex flex-col gap-3">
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
          <Button size="sm" variant="secondary" onclick={retrySave}>もう一度保存</Button>
        </div>
      </Callout.Root>
    {/if}
    {#if modelUnavailable}
      <Callout.Root>
        <Callout.Title>このモデルは現在選べません</Callout.Title>
        <Callout.Description>別のモデルを選ぶまで、機能は変更できません。</Callout.Description>
      </Callout.Root>
    {/if}
    {#if operationsState === 'error'}
      <Callout.Root variant="destructive">
        <Callout.Title>予約・アクティビティ・記憶を読み込めませんでした</Callout.Title>
        <div class="col-start-2 mt-2">
          <Button size="sm" variant="secondary" onclick={retryOperations}>再読み込み</Button>
        </div>
      </Callout.Root>
    {/if}
  </div>
  {#if operationsState === 'unsupported'}
    <p class="px-1 text-sm text-muted-foreground">
      このエージェントの予約・アクティビティ・記憶は表示できません。
    </p>
  {/if}
  <Tabs.Root bind:value={tab}>
    <Tabs.List aria-label="表示する内容">
      <Tabs.Trigger value="details">詳細</Tabs.Trigger>
      {#if memories}<Tabs.Trigger value="memory">記憶</Tabs.Trigger>{/if}
      <Tabs.Trigger value="tools">できること</Tabs.Trigger>
    </Tabs.List>

    <Tabs.Content value="details" class="gap-4">
      {#if tasks && !sheet && operationsState === 'ready'}
        {@render routineList()}
      {/if}
      <SettingsList.Root heading="設定">
        <SettingsList.Row label="プロバイダー">
          <Combobox
            label="プロバイダー"
            options={providers}
            variant="inline"
            {disabled}
            bind:value={provider}
          />
        </SettingsList.Row>
        <SettingsList.Row label="モデル">
          <Combobox
            label="モデル"
            options={models}
            variant="inline"
            mono
            {disabled}
            bind:value={model}
          />
        </SettingsList.Row>
      </SettingsList.Root>
      {#if tasks && sheet && operationsState === 'ready'}
        {@render routineList()}
      {/if}
      {#if operationsState === 'ready'}
        <section aria-labelledby={`${id}-activity`} class="flex flex-col gap-2">
          <h3 id={`${id}-activity`} class="px-1 text-xs font-normal text-muted-foreground">
            アクティビティ
          </h3>
          <ActivityFeed items={activity} compact {now} />
        </section>
      {/if}
    </Tabs.Content>

    {#if memories}
      <Tabs.Content value="memory">
        {#if remember}
          {@render separateSetting(remember, '会話中の記憶の保存')}
        {/if}
        {#if operationsState === 'ready'}
          {#if moreMemories}
            <p class="px-1 text-xs text-muted-foreground">
              最新の {memories.length} 件を表示しています。検索もこの範囲が対象です。
            </p>
          {/if}
          <InputGroup.Root>
            <InputGroup.Addon><Search strokeWidth={1.75} aria-hidden="true" /></InputGroup.Addon>
            <InputGroup.Input
              bind:value={query}
              type="search"
              placeholder="記憶を検索"
              aria-label="記憶を検索"
            />
          </InputGroup.Root>
          {#if shownMemories.length > 0}
            <ul class="flex flex-col">
              {#each shownMemories as memory (memory.memoryId)}
                <li class="flex flex-col gap-0.5 px-2.5 py-2">
                  <span class="type-xs flex items-center gap-2 text-muted-foreground">
                    <Badge class="px-1.5">{MEMORY_KIND_WORDS[memory.kind]}</Badge>
                    <span>
                      {MEMORY_ORIGIN_WORDS[memory.origin]} ·
                      <time datetime={new Date(memory.createdAt).toISOString()}>
                        {formatMemoryDate(memory.createdAt)}
                      </time>
                    </span>
                  </span>
                  <span class="text-sm">{memory.content}</span>
                </li>
              {/each}
            </ul>
          {:else}
            <p class="px-2.5 py-2 text-sm text-muted-foreground" role="status">
              {memories.length === 0
                ? 'まだ何も覚えていません'
                : '表示中の記憶に一致するものがありません'}
            </p>
          {/if}
        {/if}
      </Tabs.Content>
    {/if}
    <Tabs.Content value="tools" class="gap-4">
      {#if fixedCapabilities}
        <ul class="flex flex-col divide-y">
          {#each fixedCapabilities as capability (capability)}
            <li class="px-1 py-3 text-sm">{capability}</li>
          {/each}
        </ul>
      {:else if capabilities.length}
        <ul class="flex flex-col divide-y">
          {#each capabilities as row (row.label)}
            <li class="flex min-h-11 items-center gap-2 px-1 py-2 text-sm">
              <span class="flex-1">{row.label}</span>
              {#if row.partial}<Badge id={`${id}-${row.names[0]}`}>一部のみ</Badge>{/if}
              <Switch
                aria-label={row.label}
                aria-describedby={row.partial ? `${id}-${row.names[0]}` : undefined}
                disabled={blocked}
                bind:checked={
                  () => row.checked,
                  (enabled) => {
                    tools = toggleCapability(tools, row.names, enabled)
                  }
                }
              />
            </li>
          {/each}
        </ul>
        <section class="flex flex-col gap-1 px-1">
          <h3 class="text-xs text-muted-foreground" id={`${id}-confirm`}>実行時の確認</h3>
          {#if !policy}
            <p class="text-xs text-muted-foreground">
              個別設定を使用中です。選ぶと上の機能に一括で適用します。
            </p>
          {/if}
          <RadioGroup.Root
            aria-labelledby={`${id}-confirm`}
            disabled={blocked}
            bind:value={
              () => policy ?? '',
              (value) => {
                tools = setConfirmation(tools, value)
              }
            }
          >
            {#each CONFIRMATIONS as choice (choice.value)}
              <label class="flex min-h-9 items-center gap-2 text-sm">
                <RadioGroup.Item value={choice.value} />{choice.label}
              </label>
            {/each}
          </RadioGroup.Root>
        </section>
      {:else if operationsState === 'unsupported'}
        <p class="text-sm text-muted-foreground">このエージェントの機能は変更できません。</p>
      {/if}
      {#if registration || assignments.length}
        <section class="border-t pt-3" aria-labelledby={`${id}-mcp`}>
          <h3 class="px-1 text-xs text-muted-foreground" id={`${id}-mcp`}>外部連携（MCP）</h3>
          {#if registration}{@render separateSetting(registration, 'チャットからの登録')}{/if}
          {#each assignments as server (server.name)}
            {@render separateSetting(server, server.description)}
            {#if server.enabled && server.writeConfirmation}
              <RadioGroup.Root
                aria-label={`${server.description}の書き込み`}
                disabled={blocked}
                class="flex gap-4 px-1 pb-2 text-sm"
                bind:value={
                  () => server.writeConfirmation ?? '',
                  (value) => {
                    if (value !== 'auto' && value !== 'ask') return
                    tools = tools.map((item) =>
                      item.name === server.name ? { ...item, writeConfirmation: value } : item,
                    )
                  }
                }
              >
                <label class="flex min-h-9 items-center gap-2">
                  <RadioGroup.Item value="auto" />重要な操作のみ確認
                </label>
                <label class="flex min-h-9 items-center gap-2">
                  <RadioGroup.Item value="ask" />毎回確認
                </label>
              </RadioGroup.Root>
            {/if}
          {/each}
        </section>
      {/if}
    </Tabs.Content>
  </Tabs.Root>
</svelte:element>

{#snippet separateSetting(tool: AgentTool, label: string)}
  <div class="flex min-h-11 items-center justify-between gap-2 px-1 text-sm">
    <span class="min-w-0 wrap-anywhere">{label}</span>
    <Switch
      aria-label={label}
      disabled={blocked}
      bind:checked={
        () => tool.enabled && tool.policy !== 'deny',
        (enabled) => {
          tools = tools.map((item) =>
            item.name === tool.name
              ? {
                  ...item,
                  enabled,
                  policy: enabled && item.policy === 'deny' ? 'allow' : item.policy,
                }
              : item,
          )
        }
      }
    />
  </div>
{/snippet}

{#snippet routineList()}
  <SettingsList.Root heading="予約">
    {#each shownTasks as task (task.taskId)}
      <SettingsList.Value
        label={taskLabel(task)}
        value={
          task.state === 'paused' ? `${formatRule(task.rule)} · 停止中` : formatRule(task.rule)
        }
        valueClass="text-xs"
      />
    {:else}
      <SettingsList.Value label="予約はありません" value="" />
    {/each}
    {#if next !== undefined}
      <SettingsList.Value
        label="次回の実行"
        value={formatNextRun(next, now)}
        valueClass="text-xs"
      />
    {/if}
  </SettingsList.Root>
{/snippet}
