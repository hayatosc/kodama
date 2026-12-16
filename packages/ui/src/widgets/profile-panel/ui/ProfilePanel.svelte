<script lang="ts">
  import { Search } from '@lucide/svelte'
  import { ActivityFeed, type ActivityItem } from '#entities/activity/index.js'
  import { AgentAvatar, StatusBadge } from '#entities/agent/index.js'
  import { cn } from '#shared/lib/utils.js'
  import { Badge } from '#shared/ui/badge/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Callout from '#shared/ui/callout/index.js'
  import { Combobox, type ComboboxOption } from '#shared/ui/combobox/index.js'
  import * as InputGroup from '#shared/ui/input-group/index.js'
  import * as RadioGroup from '#shared/ui/radio-group/index.js'
  import * as SettingsList from '#shared/ui/settings-list/index.js'
  import { Switch } from '#shared/ui/switch/index.js'
  import * as Tabs from '#shared/ui/tabs/index.js'
  import {
    capabilityRows,
    confirmation,
    CONFIRMATIONS,
    setConfirmation,
    standardCapabilities,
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
    disabled = false,
    modelUnavailable = false,
    saveConflict = false,
    onresolveconflict,
    retrySave,
    tab = $bindable('details'),
    sheet = false,
    close,
    now = new Date(),
    class: className,
  }: {
    agent: ProfileAgent
    /** `AgentService.scheduledTasks`: the panel lists the active and paused ones. */
    tasks: readonly ScheduledTaskView[]
    /** `AgentConfig.model.provider`. */
    provider?: string
    providers: readonly ComboboxOption[]
    /** `AgentConfig.model.modelId`. */
    model?: string
    models: readonly ComboboxOption[]
    /** Newest first. */
    activity: readonly ActivityItem[]
    /** `AgentService.memories`: the agent's own memories, newest first. They can only be read. */
    memories: readonly MemoryView[]
    moreMemories?: boolean
    operationsState?: 'ready' | 'loading' | 'error' | 'unsupported'
    retryOperations?: () => void
    /** Grouped controls preserve individual rows until explicitly edited. */
    tools?: AgentTool[]
    /** The provider, model, and tools cannot be changed, as while they are read again. */
    disabled?: boolean
    modelUnavailable?: boolean
    saveConflict?: boolean
    onresolveconflict?: (keep: boolean) => void
    retrySave?: (() => void) | undefined
    tab?: 'details' | 'memory' | 'tools'
    /**
     * The phone's bottom sheet: the avatar and name sit in a row with
     * `close`, there is no share button, and the settings come before the reservations. The sheet
     * itself is the landmark, so the panel is no longer an `<aside>`.
     */
    sheet?: boolean
    /**
     * The button that closes the drawer or sheet holding the panel: beside the share button, or
     * at the end of the name row in the sheet.
     */
    close?: Snippet
    /** The time activity is written against; mock data passes a fixed one. */
    now?: Date
    class?: string
  } = $props()

  const id = $props.id()

  let query = $state('')
  const shownMemories = $derived(filterMemories(memories, query))
  const shownTasks = $derived(currentTasks(tasks))
  const next = $derived(nextRun(tasks))
  const blocked = $derived(disabled || modelUnavailable || operationsState === 'unsupported')
  const capabilities = $derived(capabilityRows(tools))
  const policy = $derived(confirmation(tools))
  const remember = $derived(tools.find((item) => item.name === 'remember'))
  const registration = $derived(tools.find((item) => item.name === 'mcp_registration'))
  const assignments = $derived(
    tools.filter((item) => item.external && item.enabled && item.policy !== 'deny'),
  )
  const standard = $derived(standardCapabilities(tools))
  const isStandard = $derived(
    standard.every(
      (item, i) => item.enabled === tools[i]?.enabled && item.policy === tools[i]?.policy,
    ),
  )
</script>

<!--
  The agent's profile in the right pane, 320px wide. A 72px
  avatar with the name and status badge, then three tabs: 詳細 (its reservations and next run,
  its provider and model, and a compact activity feed), 記憶 (a search and its own memories,
  read-only because no RPC edits them), and できること (capabilities and confirmation).
  Below 1280px the Workspace opens it in a drawer, and on a phone as a sheet.
-->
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
  {#if sheet}
    <div class="flex items-center gap-3 pt-1">
      <AgentAvatar {...agent.avatar} size={56} />
      <div class="flex min-w-0 flex-1 flex-col items-start gap-0.5">
        <h2 class="type-lg max-w-full truncate">{agent.displayName}</h2>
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
      <h2 class="type-lg">{agent.displayName}</h2>
      <StatusBadge status={agent.status} />
    </div>
  {/if}

  <!-- A live region from the start, so a notice that appears later is read. -->
  <div role="status" class="flex flex-col gap-3">
    {#if saveConflict}
      <Callout.Root>
        <Callout.Title>設定が別の場所で更新されました</Callout.Title>
        <Callout.Description
          >自動保存を止めています。編集中の内容は残っています。</Callout.Description
        >
        <div class="col-start-2 mt-2 flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onclick={() => onresolveconflict?.(false)}
            >最新の設定に戻す</Button
          >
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
      <Tabs.Trigger value="memory">記憶</Tabs.Trigger>
      <Tabs.Trigger value="tools">できること</Tabs.Trigger>
    </Tabs.List>

    <Tabs.Content value="details" class="gap-4">
      {#if !sheet && operationsState === 'ready'}
        {@render routineList()}
      {/if}
      <SettingsList.Root heading="設定">
        <SettingsList.Row label="プロバイダー">
          <Combobox
            label="プロバイダー"
            options={providers}
            variant="inline"
            disabled={disabled || operationsState === 'unsupported'}
            bind:value={provider}
          />
        </SettingsList.Row>
        <SettingsList.Row label="モデル">
          <Combobox
            label="モデル"
            options={models}
            variant="inline"
            mono
            disabled={disabled || operationsState === 'unsupported'}
            bind:value={model}
          />
        </SettingsList.Row>
      </SettingsList.Root>
      {#if sheet && operationsState === 'ready'}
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
                  <span
                    >{MEMORY_ORIGIN_WORDS[memory.origin]} ·
                    <time datetime={new Date(memory.createdAt).toISOString()}
                      >{formatMemoryDate(memory.createdAt)}</time
                    ></span
                  >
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

    <Tabs.Content value="tools" class="gap-4">
      {#if capabilities.length}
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
          {#if !policy}<p class="text-xs text-muted-foreground">
              個別設定を使用中です。選ぶと上の機能に一括で適用します。
            </p>{/if}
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
              <label class="flex min-h-9 items-center gap-2 text-sm"
                ><RadioGroup.Item value={choice.value} />{choice.label}</label
              >
            {/each}
          </RadioGroup.Root>
          {#if policy === 'standard'}
            <p class="text-xs text-muted-foreground">
              ファイル削除、他のエージェントへの送信、予約の追加・変更・取消、エージェント作成の前に確認します。
            </p>
          {/if}
        </section>
        {#if !isStandard}
          <Button
            variant="secondary"
            size="sm"
            disabled={blocked}
            onclick={() => {
              tools = standard
            }}>標準に戻す（全機能オン・重要時に確認）</Button
          >
        {/if}
      {:else if operationsState === 'unsupported'}
        <p class="text-sm text-muted-foreground">このエージェントの機能は変更できません。</p>
      {/if}
      {#if registration || assignments.length}
        <section class="border-t pt-3" aria-labelledby={`${id}-mcp`}>
          <h3 class="px-1 text-xs text-muted-foreground" id={`${id}-mcp`}>外部連携（MCP）</h3>
          {#if registration}{@render separateSetting(registration, 'チャットからの登録')}{/if}
          {#if assignments.length}<p class="px-1 text-xs text-muted-foreground">
              割り当て済み：{assignments.length} 件
            </p>{/if}
        </section>
      {/if}
    </Tabs.Content>
  </Tabs.Root>
</svelte:element>

{#snippet separateSetting(tool: AgentTool, label: string)}
  <div class="flex min-h-11 items-center justify-between gap-2 px-1 text-sm">
    {label}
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
        value={task.state === 'paused'
          ? `${formatRule(task.rule)} · 停止中`
          : formatRule(task.rule)}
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
