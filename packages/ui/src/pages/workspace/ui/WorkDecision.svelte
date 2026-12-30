<script lang="ts">
  import MessageCircleQuestionMark from '@lucide/svelte/icons/message-circle-question-mark'
  import ShieldQuestionMark from '@lucide/svelte/icons/shield-question-mark'
  import { SvelteMap } from 'svelte/reactivity'
  import { formatDeadline } from '#features/resolve-tool-call/index.js'
  import { answerWithin } from '#shared/api/answer-within.js'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { watch } from '#shared/lib/effects/index.js'
  import { formatToolDisplayName } from '#shared/lib/mcp.js'
  import { Button } from '#shared/ui/button/index.js'
  import { Checkbox } from '#shared/ui/checkbox/index.js'
  import { ChoiceOption } from '#shared/ui/choice-option/index.js'
  import * as RadioGroup from '#shared/ui/radio-group/index.js'
  import { answerWork, resolveWorkApproval, workProgress } from '../api/workspace.remote.js'
  import { awaitsOperator } from '../model/work-view.js'
  import type { WorkspaceWorkSummary, WorkProgressCall } from '@kodama/agents/protocol'

  let {
    work,
    author,
    refresh,
    open,
  }: {
    work: WorkspaceWorkSummary
    author: string
    refresh: () => Promise<void>
    open: () => void
  } = $props()
  const id = $props.id()
  const query = $derived(workProgress({ workspaceId: work.workspaceId, workId: work.workId }))
  const genericReason = /^Tool .+ requires operator approval before execution$/
  type Decision = 'answer' | 'approve' | 'approve-all' | 'deny'
  const requests = new SvelteMap<string, string>()
  let selections = $state<Record<string, number[]>>({})
  let deciding = $state<`${string}:${Decision}`>()
  const busy = $derived(deciding !== undefined)
  let error = $state<string>()
  watch(
    () => work.revision,
    () => {
      void query.refresh().catch(() => undefined)
    },
  )

  function toggle(call: WorkProgressCall, index: number): void {
    const current = selections[call.approvalId] ?? []
    selections[call.approvalId] = current.includes(index)
      ? current.filter((value) => value !== index)
      : [...current, index]
  }

  function selectionHint(minimum: number, maximum: number): string {
    if (maximum === 1) return '1つ選んでください'
    if (minimum === maximum) return `${minimum}つ選んでください`
    return minimum > 1 ? `${minimum}〜${maximum}個選んでください` : '複数選択できます'
  }

  async function respond(approvalId: string, decision: Decision): Promise<void> {
    if (busy) return
    const selected = selections[approvalId] ?? []
    const key = `${approvalId}:${decision}:${selected.join(',')}`
    const requestId = requests.get(key) ?? crypto.randomUUID()
    requests.set(key, requestId)
    const input = { workspaceId: work.workspaceId, workId: work.workId, approvalId, requestId }
    deciding = `${approvalId}:${decision}`
    error = undefined
    try {
      if (decision === 'answer') await answerWithin(answerWork({ ...input, selected }))
      else if (decision === 'approve-all')
        await answerWithin(resolveWorkApproval({ ...input, decision: 'approve', scope: 'work' }))
      else await answerWithin(resolveWorkApproval({ ...input, decision }))
    } catch (failure) {
      error = formatFailureReason(failure)
    } finally {
      await Promise.allSettled([query.refresh(), refresh()].map((read) => answerWithin(read)))
      deciding = undefined
    }
  }
</script>

{#if query.error !== undefined}
  <div
    role="alert"
    class="flex flex-wrap items-center gap-2 text-sm wrap-anywhere text-destructive"
  >
    {author} からの確認を読み込めませんでした
    <Button
      size="sm"
      variant="secondary"
      onclick={() => void query.refresh().catch(() => undefined)}
    >
      再読み込み
    </Button>
  </div>
{:else if query.current && awaitsOperator(query.current.status)}
  {#each query.current.pending as call (call.approvalId)}
    {const selected = $derived(selections[call.approvalId] ?? [])}
    {const minimum = $derived(call.minSelections ?? 1)}
    {const maximum = $derived(call.maxSelections ?? 1)}
    {const choices = $derived(
      (call.choices ?? []).map((choice, index) => ({ ...choice, value: choice.index ?? index })),
    )}
    <section
      class="flex w-full max-w-message min-w-0 flex-col gap-2 self-start rounded-2xl border bg-card p-4 text-sm wrap-anywhere"
      aria-label={`${author} からの確認`}
    >
      <h3 class="flex items-start gap-1.5 font-semibold icon:text-live">
        {#if call.kind === 'question'}
          <MessageCircleQuestionMark class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        {:else}
          <ShieldQuestionMark class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        {/if}
        <span class="min-w-0 text-balance">
          {author} からの{call.kind === 'question' ? '質問' : '承認依頼'}
        </span>
      </h3>
      <button
        type="button"
        class="max-w-full self-start truncate p-0 text-xs text-muted-foreground hover:underline"
        aria-label={`作業「${work.title}」を開く`}
        onclick={open}
      >
        {work.title}
      </button>
      {#if call.question}<p class="whitespace-pre-wrap">{call.question}</p>{/if}
      {#if call.kind === 'approval' && call.toolName}
        <p>許可する操作: {formatToolDisplayName(call.toolName)}</p>
      {/if}
      {#if call.target && call.target !== call.toolName}
        <p>対象: {call.target}</p>
      {/if}
      {#if call.reason && !genericReason.test(call.reason)}
        <p class="text-muted-foreground">理由: {call.reason}</p>
      {/if}
      {#if call.kind === 'question'}
        <p class="text-xs text-muted-foreground" id={`${id}-${call.approvalId}`}>
          {selectionHint(minimum, maximum)}
        </p>
        {#if maximum === 1}
          <RadioGroup.Root
            aria-labelledby={`${id}-${call.approvalId}`}
            disabled={busy}
            bind:value={
              () => String(selections[call.approvalId]?.[0] ?? ''),
              (value) => (selections[call.approvalId] = [Number(value)])
            }
          >
            {#each choices as choice (choice.value)}
              <ChoiceOption label={choice.label} detail={choice.detail}>
                <RadioGroup.Item class="mt-0.5" value={String(choice.value)} />
              </ChoiceOption>
            {/each}
          </RadioGroup.Root>
        {:else}
          <fieldset disabled={busy} aria-labelledby={`${id}-${call.approvalId}`}>
            {#each choices as choice (choice.value)}
              <ChoiceOption label={choice.label} detail={choice.detail}>
                <Checkbox
                  class="mt-0.5"
                  checked={selected.includes(choice.value)}
                  disabled={selected.length >= maximum && !selected.includes(choice.value)}
                  onchange={() => toggle(call, choice.value)}
                />
              </ChoiceOption>
            {/each}
          </fieldset>
        {/if}
      {/if}
      <div class="flex flex-wrap items-center justify-end gap-2 border-t pt-3">
        {#if call.expiresAt}
          <span class="me-auto text-xs text-muted-foreground max-sm:basis-full">
            期限
            <time datetime={new Date(call.expiresAt).toISOString()}>
              {formatDeadline(call.expiresAt)}
            </time>
          </span>
        {/if}
        {#if call.kind === 'question'}
          <Button
            size="sm"
            disabled={busy || selected.length < minimum}
            onclick={() => void respond(call.approvalId, 'answer')}
          >
            {deciding === `${call.approvalId}:answer` ? '回答中…' : '回答する'}
          </Button>
        {:else}
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onclick={() => void respond(call.approvalId, 'deny')}
          >
            {deciding === `${call.approvalId}:deny` ? '拒否中…' : '拒否'}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onclick={() => void respond(call.approvalId, 'approve-all')}
          >
            {deciding === `${call.approvalId}:approve-all` ? '承認中…' : 'この作業はすべて承認'}
          </Button>
          <Button
            size="sm"
            disabled={busy}
            onclick={() => void respond(call.approvalId, 'approve')}
          >
            {deciding === `${call.approvalId}:approve` ? '承認中…' : '承認'}
          </Button>
        {/if}
      </div>
    </section>
  {/each}
{/if}
{#if error}<p class="text-sm text-destructive" role="alert">{error}</p>{/if}
