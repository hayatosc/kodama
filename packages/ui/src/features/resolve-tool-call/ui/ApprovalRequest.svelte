<script lang="ts">
  import { ShieldQuestionMark } from '@lucide/svelte'
  import { focusableWhileScrolling } from '#shared/lib/scroll-focus.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as RadioGroup from '#shared/ui/radio-group/index.js'
  import {
    APPROVAL_STATE_WORDS,
    formatArguments,
    formatDeadline,
    PERMISSIONS,
    proposedPermissions,
  } from '../model/approval.js'
  import type {
    AgentPermissions,
    DeferredCallView,
    ResolveDeferredCallRequest,
  } from '@kodama/agents/protocol'

  let {
    call,
    readOnly = false,
    onresolve,
    class: className,
  }: {
    /** One of `AgentService.deferredCalls`. */
    call: DeferredCallView
    readOnly?: boolean
    /** 承認 or 拒否: the caller passes it to `resolveDeferredCall` with the request's ID. */
    onresolve: (
      decision: ResolveDeferredCallRequest['decision'],
      agentPermissions?: AgentPermissions,
    ) => void
    class?: string
  } = $props()

  const id = $props.id()
  const creating = $derived(call.toolName === 'create_agent')
  // Live updates can replace the same request object while the operator is choosing.
  let selectedPermissions = $state<AgentPermissions>()
  const permissions = $derived(selectedPermissions ?? proposedPermissions(call.argumentsJson))
</script>

<!--
  A tool call the agent deferred because its policy is 確認, or 自動 judged it risky (docs/agents.md
  — Tool approvals). It sits in the conversation where the call happened: the tool, why it waits,
  the arguments, and 承認 or 拒否 until its deadline. The turn has already finished, so the
  conversation goes on meanwhile; approving lets one retry with these exact arguments run once.
-->
<section
  aria-labelledby={`${id}-title`}
  data-slot="approval-request"
  data-state={call.state}
  class={cn('flex w-full max-w-message flex-col gap-2 rounded-xl border bg-card p-3', className)}
>
  <h3 id={`${id}-title`} class="flex items-center gap-2 text-sm font-normal">
    <ShieldQuestionMark class="text-running" strokeWidth={1.75} aria-hidden="true" />
    <span><span class="mono-sm font-semibold">{call.toolName}</span> の実行に承認が必要です</span>
  </h3>
  <p class="text-sm text-muted-foreground">{call.reason}</p>
  <pre
    {@attach focusableWhileScrolling}
    class="mono-sm m-0 max-h-28 overflow-auto rounded-lg bg-muted px-3 py-2 wrap-anywhere whitespace-pre-wrap">{formatArguments(
      call.argumentsJson,
    )}</pre>
  {#if call.state === 'pending'}
    {#if creating}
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
            <span
              >{choice.label}<span class="block text-xs text-muted-foreground">{choice.detail}</span
              ></span
            >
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
      <span class="me-auto text-xs text-muted-foreground"
        >期限 <time datetime={new Date(call.expiresAt).toISOString()}
          >{formatDeadline(call.expiresAt)}</time
        ></span
      >
      <Button variant="secondary" size="sm" disabled={readOnly} onclick={() => onresolve('deny')}
        >拒否</Button
      >
      <Button
        size="sm"
        disabled={readOnly}
        onclick={() => onresolve('approve', creating ? permissions : undefined)}>承認</Button
      >
    </div>
  {:else}
    <p class="text-xs text-muted-foreground" role="status">
      {APPROVAL_STATE_WORDS[call.state]}{call.operatorNote ? ` · ${call.operatorNote}` : ''}
    </p>
  {/if}
</section>
