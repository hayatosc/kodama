<script lang="ts">
  import Shield from '@lucide/svelte/icons/shield'
  import ShieldQuestionMark from '@lucide/svelte/icons/shield-question-mark'
  import { AvatarPicker, avatarFrom } from '#entities/agent/index.js'
  import { formatToolDisplayName, type McpToolDisplayMap } from '#shared/lib/mcp.js'
  import { focusableWhileScrolling } from '#shared/lib/scroll-focus.js'
  import { cn } from '#shared/lib/utils.js'
  import * as Accordion from '#shared/ui/accordion/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import { ChoiceOption } from '#shared/ui/choice-option/index.js'
  import * as RadioGroup from '#shared/ui/radio-group/index.js'
  import {
    APPROVAL_STATE_WORDS,
    approvalFields,
    formatArguments,
    formatDeadline,
    PERMISSIONS,
    creationProposal,
    contactMessage,
    proposedAvatar,
    reasonParts,
    scheduleText,
  } from '../model/approval.js'
  import type {
    AgentPermissions,
    AvatarChoice,
    DeferredCallView,
    ResolveDeferredCallRequest,
  } from '@kodama/agents/protocol'

  let {
    call,
    toolLabel,
    recipientName,
    mcpTools,
    readOnly = false,
    onresolve,
    class: className,
  }: {
    call: DeferredCallView
    toolLabel?: string
    recipientName?: string
    mcpTools?: McpToolDisplayMap | undefined
    readOnly?: boolean
    onresolve: (
      decision: ResolveDeferredCallRequest['decision'],
      options?: Pick<ResolveDeferredCallRequest, 'agentPermissions' | 'agentAvatar' | 'scope'>,
    ) => void | Promise<void>
    class?: string
  } = $props()

  const id = $props.id()
  const message = $derived(contactMessage(call))
  const creating = $derived(call.toolName === 'create_agent')
  let scope = $state<NonNullable<ResolveDeferredCallRequest['scope']>>('once')
  const scopes = [
    { value: 'once', label: '今回だけ', detail: 'この内容の実行だけを許可します。' },
    {
      value: 'session',
      label: 'この会話中',
      detail: '新しい会話を始めるまで、内容が変わっても確認しません（最長24時間）。',
    },
    {
      value: 'always',
      label: '今後も許可',
      detail: 'エージェントの設定を変更するまで、内容が変わっても確認しません。',
    },
  ] as const
  const { fields, refers } = $derived(approvalFields(call, mcpTools))
  const explained = $derived(reasonParts(call))
  let deciding = $state<ResolveDeferredCallRequest['decision']>()
  const locked = $derived(readOnly || deciding !== undefined)

  async function decide(...request: Parameters<typeof onresolve>): Promise<void> {
    if (locked) return
    deciding = request[0]
    try {
      await onresolve(...request)
    } finally {
      deciding = undefined
    }
  }
  let selectedPermissions = $state<AgentPermissions>()
  const proposal = $derived(creating ? creationProposal(call.argumentsJson) : undefined)
  const permissions = $derived(selectedPermissions ?? proposal?.permissions ?? 'standard')
  let pickingAvatar = $state(false)
  let pickedAvatar = $state.raw<AvatarChoice>({})
  const agentAvatar = $derived({
    ...avatarFrom(call.approvalId),
    ...proposedAvatar(call.argumentsJson),
    ...pickedAvatar,
  })
</script>

<div
  role="group"
  aria-labelledby={`${id}-title`}
  data-slot="approval-request"
  data-state={call.state}
  class={cn(
    'flex w-full max-w-message min-w-0 flex-col gap-2 rounded-xl border bg-card p-3',
    className,
  )}
>
  <h3 id={`${id}-title`} class="flex items-center gap-2 text-sm font-normal">
    {#if call.state === 'pending'}
      <ShieldQuestionMark
        class="size-5 shrink-0 text-running"
        strokeWidth={1.75}
        aria-hidden="true"
      />
    {:else}
      <Shield class="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
    {/if}
    <span class="min-w-0 text-balance">
      <span class="font-semibold wrap-anywhere">
        {toolLabel ?? formatToolDisplayName(call.toolName)}
      </span>{#if call.state === 'pending'}には承認が必要です{/if}
    </span>
  </h3>
  {#if message === undefined && (!call.grantTarget || refers) && !call.toolName.startsWith('mcp_')}
    <p class="text-sm wrap-anywhere whitespace-pre-line text-muted-foreground">
      {explained.statement}
    </p>
    {#if explained.changes.length}
      <dl class="m-0 flex flex-col gap-2 rounded-lg border px-3 py-2 text-sm">
        {#each explained.changes as change (change.label)}
          <div class="min-w-0">
            <dt class="text-xs font-semibold">{change.label}</dt>
            <dd
              {@attach focusableWhileScrolling}
              class={cn(
                'm-0 max-h-26 scrollbar-thin overflow-y-auto overscroll-contain wrap-anywhere',
                change.label === '削除' && 'text-muted-foreground line-through',
              )}
            >
              {change.text}
            </dd>
          </div>
        {/each}
      </dl>
    {/if}
  {/if}
  {#snippet argumentsBlock()}
    <pre
      {@attach focusableWhileScrolling}
      class="mono-sm m-0 max-h-44 scrollbar-thin overflow-auto overscroll-contain rounded-lg bg-muted px-3 py-2 wrap-anywhere whitespace-pre-wrap"
      >{formatArguments(call.argumentsJson)}</pre>
  {/snippet}
  {#if message !== undefined}
    <div class="min-w-0 rounded-lg bg-muted px-3 py-2 text-sm wrap-anywhere">
      <h4 class="mb-1 font-semibold">{recipientName ?? '不明なエージェント'}への依頼内容</h4>
      <p
        {@attach focusableWhileScrolling}
        class="max-h-44 scrollbar-thin overflow-y-auto overscroll-contain whitespace-pre-wrap"
      >
        {message}
      </p>
    </div>
  {:else if proposal?.preview && !call.grantTarget && call.state === 'pending'}
    {#if proposal.preview.systemPrompt}
      <div class="rounded-lg bg-muted px-3 py-2 text-sm">
        <h4 class="mb-1 font-semibold">エージェントへの指示</h4>
        <p
          {@attach focusableWhileScrolling}
          class="max-h-44 scrollbar-thin overflow-y-auto overscroll-contain wrap-anywhere whitespace-pre-wrap"
        >
          {proposal.preview.systemPrompt}
        </p>
      </div>
    {/if}
    {#if proposal.preview.reservations?.length}
      <div class="rounded-lg bg-muted px-3 py-2 text-sm">
        <h4 class="mb-1 font-semibold">エージェントの予約</h4>
        <ul class="m-0 flex list-none flex-col gap-2 p-0">
          {#each proposal.preview.reservations as reservation, i (i)}
            <li class="wrap-anywhere">
              <span class="block font-semibold whitespace-pre-line">
                {scheduleText(reservation.schedule) ?? JSON.stringify(reservation.schedule)}
              </span>
              <p
                {@attach focusableWhileScrolling}
                class="m-0 max-h-26 scrollbar-thin overflow-y-auto overscroll-contain whitespace-pre-wrap"
              >
                {reservation.instruction}
              </p>
            </li>
          {/each}
        </ul>
      </div>
    {/if}
    <Accordion.Item class="border-0">
      <Accordion.Trigger
        class="min-h-8 cursor-pointer py-1 text-muted-foreground pointer-coarse:min-h-11"
      >
        作成内容の詳細
      </Accordion.Trigger>
      {@render argumentsBlock()}
    </Accordion.Item>
  {:else if fields.length}
    <dl
      {@attach focusableWhileScrolling}
      class="m-0 flex max-h-60 scrollbar-thin flex-col gap-2 overflow-y-auto overscroll-contain rounded-lg bg-muted px-3 py-2 text-sm"
    >
      {#each fields as field (field.name)}
        <div class="min-w-0">
          <dt class="text-xs wrap-anywhere text-muted-foreground">{field.name}</dt>
          <dd class="m-0 wrap-anywhere whitespace-pre-wrap">{field.value || '（空）'}</dd>
        </div>
      {/each}
    </dl>
  {:else if !refers && formatArguments(call.argumentsJson) !== '{}'}
    {@render argumentsBlock()}
  {/if}
  {#if call.state === 'pending'}
    {#if creating}
      <AvatarPicker
        label="新しいエージェントのアバター"
        bind:expanded={pickingAvatar}
        identity={agentAvatar}
        disabled={locked}
        onpick={(choice) => (pickedAvatar = { ...pickedAvatar, ...choice })}
      />
      <h4 class="text-sm font-semibold" id={`${id}-permissions`}>新しいエージェントの権限</h4>
      <RadioGroup.Root
        aria-labelledby={`${id}-permissions`}
        disabled={locked}
        bind:value={
          () => permissions,
          (value) => {
            const selected = PERMISSIONS.find((item) => item.value === value)
            if (selected) selectedPermissions = selected.value
          }
        }
      >
        {#each PERMISSIONS as choice (choice.value)}
          <ChoiceOption label={choice.label} detail={choice.detail}>
            <RadioGroup.Item class="mt-0.5" value={choice.value} />
          </ChoiceOption>
        {/each}
      </RadioGroup.Root>
    {/if}
    {#if call.grantTarget}
      <h4 class="text-sm font-semibold" id={`${id}-scope`}>許可する範囲</h4>
      <RadioGroup.Root aria-labelledby={`${id}-scope`} disabled={locked} bind:value={scope}>
        {#each scopes as choice (choice.value)}
          <ChoiceOption label={choice.label} detail={choice.detail}>
            <RadioGroup.Item class="mt-0.5" value={choice.value} />
          </ChoiceOption>
        {/each}
      </RadioGroup.Root>
    {/if}
    {#if readOnly}
      <p class="text-sm text-muted-foreground">
        承認・拒否するにはエージェントを再開してください。
      </p>
    {/if}
    <div class="flex flex-wrap items-center justify-end gap-2 border-t pt-3">
      <span class="me-auto text-xs text-muted-foreground">
        承認期限
        <time datetime={new Date(call.expiresAt).toISOString()}>
          {formatDeadline(call.expiresAt)}
        </time>
      </span>
      <Button variant="secondary" size="sm" disabled={locked} onclick={() => void decide('deny')}>
        {deciding === 'deny' ? '拒否中…' : '拒否'}
      </Button>
      <Button
        size="sm"
        disabled={locked}
        onclick={() =>
          void decide('approve', {
            ...(creating && { agentPermissions: permissions, agentAvatar }),
            ...(call.grantTarget && { scope }),
          })
        }
      >
        {deciding === 'approve' ? '承認中…' : '承認'}
      </Button>
    </div>
  {:else}
    <p class="text-xs text-muted-foreground" role="status">
      {APPROVAL_STATE_WORDS[call.state]}{call.operatorNote ? ` · ${call.operatorNote}` : ''}
    </p>
  {/if}
</div>
