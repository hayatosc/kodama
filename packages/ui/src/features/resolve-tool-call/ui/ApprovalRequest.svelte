<script lang="ts">
  import Shield from '@lucide/svelte/icons/shield'
  import ShieldQuestionMark from '@lucide/svelte/icons/shield-question-mark'
  import { AgentAvatar, AvatarPicker, avatarFrom } from '#entities/agent/index.js'
  import { formatToolDisplayName } from '#shared/lib/mcp.js'
  import { focusableWhileScrolling } from '#shared/lib/scroll-focus.js'
  import { cn } from '#shared/lib/utils.js'
  import * as Accordion from '#shared/ui/accordion/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import { ChoiceOption } from '#shared/ui/choice-option/index.js'
  import * as RadioGroup from '#shared/ui/radio-group/index.js'
  import {
    APPROVAL_STATE_WORDS,
    formatArguments,
    formatDeadline,
    PERMISSIONS,
    creationProposal,
    contactMessage,
    proposedAvatar,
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
    readOnly = false,
    onresolve,
    class: className,
  }: {
    call: DeferredCallView
    toolLabel?: string
    recipientName?: string
    readOnly?: boolean
    onresolve: (
      decision: ResolveDeferredCallRequest['decision'],
      options?: Pick<ResolveDeferredCallRequest, 'agentPermissions' | 'agentAvatar' | 'scope'>,
    ) => void
    class?: string
  } = $props()

  const id = $props.id()
  const message = $derived(contactMessage(call))
  const creating = $derived(call.toolName === 'create_agent')
  let scope = $state<NonNullable<ResolveDeferredCallRequest['scope']>>('once')
  const scopes = [
    { value: 'once', label: '今回だけ' },
    { value: 'session', label: 'この会話中' },
    { value: 'always', label: '今後も許可' },
  ] as const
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

<section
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
  {#if message === undefined && !call.grantTarget && !call.toolName.startsWith('mcp_')}
    <p class="text-sm wrap-anywhere text-muted-foreground">{call.reason}</p>
  {/if}
  {#snippet argumentsBlock()}
    <pre
      {@attach focusableWhileScrolling}
      class="mono-sm m-0 max-h-44 scrollbar-thin overflow-auto overscroll-contain rounded-lg bg-muted px-3 py-2 wrap-anywhere whitespace-pre-wrap">{formatArguments(
        call.argumentsJson,
      )}</pre>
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
    <Accordion.Item class="border-0">
      <Accordion.Trigger
        class="min-h-8 cursor-pointer py-1 text-muted-foreground pointer-coarse:min-h-11"
      >
        作成内容の詳細
      </Accordion.Trigger>
      {@render argumentsBlock()}
    </Accordion.Item>
  {:else}
    {@render argumentsBlock()}
  {/if}
  {#if call.state === 'pending'}
    {#if creating}
      <div class="flex items-center justify-between gap-2">
        <h4 class="text-sm font-semibold">新しいエージェントのアバター</h4>
        <Button
          variant="secondary"
          size="sm"
          disabled={readOnly}
          aria-expanded={pickingAvatar}
          onclick={() => (pickingAvatar = !pickingAvatar)}
        >
          {pickingAvatar ? '閉じる' : '変更'}
        </Button>
      </div>
      {#if pickingAvatar}
        <AvatarPicker
          identity={agentAvatar}
          disabled={readOnly}
          onpick={(choice) => (pickedAvatar = { ...pickedAvatar, ...choice })}
        />
      {:else}
        <AgentAvatar {...agentAvatar} size={72} />
      {/if}
      <h4 class="text-sm font-semibold" id={`${id}-permissions`}>新しいエージェントの権限</h4>
      <RadioGroup.Root
        aria-labelledby={`${id}-permissions`}
        disabled={readOnly}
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
      <RadioGroup.Root aria-labelledby={`${id}-scope`} disabled={readOnly} bind:value={scope}>
        {#each scopes as choice (choice.value)}
          <ChoiceOption label={choice.label}>
            <RadioGroup.Item value={choice.value} />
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
        承認期限 <time datetime={new Date(call.expiresAt).toISOString()}>
          {formatDeadline(call.expiresAt)}
        </time>
      </span>
      <Button variant="secondary" size="sm" disabled={readOnly} onclick={() => onresolve('deny')}>
        拒否
      </Button>
      <Button
        size="sm"
        disabled={readOnly}
        onclick={() =>
          onresolve('approve', {
            ...(creating && { agentPermissions: permissions, agentAvatar }),
            ...(call.grantTarget && { scope }),
          })}
      >
        承認
      </Button>
    </div>
  {:else}
    <p class="text-xs text-muted-foreground" role="status">
      {APPROVAL_STATE_WORDS[call.state]}{call.operatorNote ? ` · ${call.operatorNote}` : ''}
    </p>
  {/if}
</section>
