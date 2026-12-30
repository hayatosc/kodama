<script lang="ts">
  import ShieldQuestionMark from '@lucide/svelte/icons/shield-question-mark'
  import { AgentAvatar, AvatarPicker, avatarFrom } from '#entities/agent/index.js'
  import { formatToolDisplayName } from '#shared/lib/mcp.js'
  import { focusableWhileScrolling } from '#shared/lib/scroll-focus.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as RadioGroup from '#shared/ui/radio-group/index.js'
  import {
    APPROVAL_STATE_WORDS,
    formatArguments,
    formatDeadline,
    PERMISSIONS,
    proposedAvatar,
    proposedPermissions,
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
    readOnly = false,
    onresolve,
    class: className,
  }: {
    call: DeferredCallView
    toolLabel?: string
    readOnly?: boolean
    onresolve: (
      decision: ResolveDeferredCallRequest['decision'],
      options?: Pick<ResolveDeferredCallRequest, 'agentPermissions' | 'agentAvatar' | 'scope'>,
    ) => void
    class?: string
  } = $props()

  const id = $props.id()
  const creating = $derived(call.toolName === 'create_agent')
  let scope = $state<NonNullable<ResolveDeferredCallRequest['scope']>>('once')
  const scopes = [
    { value: 'once', label: '今回だけ' },
    { value: 'session', label: 'この会話中' },
    { value: 'always', label: '今後も許可' },
  ] as const
  let selectedPermissions = $state<AgentPermissions>()
  const permissions = $derived(selectedPermissions ?? proposedPermissions(call.argumentsJson))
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
  class={cn('flex w-full max-w-message flex-col gap-2 rounded-xl border bg-card p-3', className)}
>
  <h3 id={`${id}-title`} class="flex items-center gap-2 text-sm font-normal">
    <ShieldQuestionMark class="text-running" strokeWidth={1.75} aria-hidden="true" />
    <span>
      <span class="mono-sm font-semibold">{toolLabel ?? formatToolDisplayName(call.toolName)}</span>
      の実行に承認が必要です
    </span>
  </h3>
  {#if !call.grantTarget && !call.toolName.startsWith('mcp_')}
    <p class="text-sm text-muted-foreground">
      {call.reason}
    </p>
  {/if}
  <pre
    {@attach focusableWhileScrolling}
    class="mono-sm m-0 max-h-28 overflow-auto rounded-lg bg-muted px-3 py-2 wrap-anywhere whitespace-pre-wrap"
    >{formatArguments(call.argumentsJson)}</pre>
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
          <label class="flex items-start gap-2 py-1 text-sm">
            <RadioGroup.Item class="mt-0.5" value={choice.value} />
            <span>
              {choice.label}<span class="block text-xs text-muted-foreground">{choice.detail}</span>
            </span>
          </label>
        {/each}
      </RadioGroup.Root>
    {/if}
    {#if call.grantTarget}
      <h4 class="text-sm font-semibold" id={`${id}-scope`}>許可する範囲</h4>
      <RadioGroup.Root aria-labelledby={`${id}-scope`} disabled={readOnly} bind:value={scope}>
        {#each scopes as choice (choice.value)}
          <label class="flex items-center gap-2 py-1 text-sm">
            <RadioGroup.Item value={choice.value} />
            {choice.label}
          </label>
        {/each}
      </RadioGroup.Root>
    {/if}
    {#if readOnly}
      <p class="text-sm text-muted-foreground">
        承認・拒否するにはエージェントを再開してください。
      </p>
    {/if}
    <div class="flex flex-wrap items-center justify-end gap-2">
      <span class="me-auto text-xs text-muted-foreground">
        期限
        <time datetime={new Date(call.expiresAt).toISOString()}>
          {formatDeadline(call.expiresAt)}
        </time>
      </span>
      <Button variant="destructive" size="sm" disabled={readOnly} onclick={() => onresolve('deny')}>
        拒否
      </Button>
      <Button
        variant="approve"
        size="sm"
        disabled={readOnly}
        onclick={() =>
          onresolve('approve', {
            ...(creating && { agentPermissions: permissions, agentAvatar }),
            ...(call.grantTarget && { scope }),
          })
        }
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
