<script lang="ts">
  import MessageCircleQuestionMark from '@lucide/svelte/icons/message-circle-question-mark'
  import ShieldQuestionMark from '@lucide/svelte/icons/shield-question-mark'
  import { SvelteMap } from 'svelte/reactivity'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { watch } from '#shared/lib/effects/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import {
    answerWork,
    resolveWorkApproval,
    workProgress,
  } from '#widgets/app-shell/@x/workspace-work-panel.js'
  import { toolLabel } from '../model/work-tools.js'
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
  const query = $derived(workProgress({ workspaceId: work.workspaceId, workId: work.workId }))
  const genericReason = /^Tool .+ requires operator approval before execution$/
  const requests = new SvelteMap<string, string>()
  let selections = $state<Record<string, number[]>>({})
  let busy = $state(false)
  let error = $state<string>()
  watch(
    () => work.revision,
    () => {
      void query.refresh().catch(() => undefined)
    },
  )

  function toggle(call: WorkProgressCall, index: number): void {
    const current = selections[call.approvalId] ?? []
    selections[call.approvalId] =
      call.maxSelections === 1
        ? [index]
        : current.includes(index)
          ? current.filter((value) => value !== index)
          : [...current, index]
  }

  async function respond(
    approvalId: string,
    decision: 'answer' | 'approve' | 'deny',
  ): Promise<void> {
    if (busy) return
    const selected = selections[approvalId] ?? []
    const key = `${approvalId}:${decision}:${selected.join(',')}`
    const requestId = requests.get(key) ?? crypto.randomUUID()
    requests.set(key, requestId)
    const input = { workspaceId: work.workspaceId, workId: work.workId, approvalId, requestId }
    busy = true
    error = undefined
    try {
      if (decision === 'answer') await answerWork({ ...input, selected })
      else await resolveWorkApproval({ ...input, decision })
    } catch (failure) {
      error = formatFailureReason(failure)
    } finally {
      await Promise.allSettled([query.refresh(), refresh()])
      busy = false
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
{:else if query.current?.status === 'waiting_input' || query.current?.status === 'waiting_approval'}
  {#each query.current.pending as call (call.approvalId)}
    {const selected = $derived(selections[call.approvalId] ?? [])}
    <section
      class="flex w-full max-w-xl min-w-0 flex-col gap-3 self-start rounded-2xl border bg-card p-4 text-sm wrap-anywhere"
      aria-label={`${author} からの確認`}
    >
      <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h3 class="flex min-w-0 items-center gap-1.5 font-semibold icon:text-live">
          {#if call.kind === 'question'}
            <MessageCircleQuestionMark class="size-4 shrink-0" aria-hidden="true" />
          {:else}
            <ShieldQuestionMark class="size-4 shrink-0" aria-hidden="true" />
          {/if}
          <span class="truncate">{author}</span><span class="shrink-0">
            からの{call.kind === 'question' ? '質問' : '承認依頼'}
          </span>
        </h3>
        <button
          type="button"
          class="min-w-0 truncate text-xs text-muted-foreground hover:underline"
          onclick={open}
        >
          {work.title}
        </button>
      </div>
      {#if call.question}<p class="whitespace-pre-wrap">{call.question}</p>{/if}
      {#if call.kind === 'approval' && call.toolName}
        <p>許可する操作: {toolLabel(call.toolName)}</p>
      {/if}
      {#if call.target && call.target !== call.toolName}
        <p>対象: {call.target.replace(/^filename:\s*/, '')}</p>
      {/if}
      {#if call.reason}
        <p class="text-xs text-muted-foreground">
          理由: {genericReason.test(call.reason) ? '実行前に確認が必要です' : call.reason}
        </p>
      {/if}
      {#if call.expiresAt}
        <p class="text-xs text-muted-foreground">
          期限: {new Date(call.expiresAt).toLocaleString('ja-JP')}
        </p>
      {/if}
      {#if call.kind === 'question'}
        <fieldset disabled={busy} class="flex min-w-0 flex-col gap-1">
          <legend class="mb-1 text-xs text-muted-foreground">
            {call.minSelections ?? 1}{(call.maxSelections ?? 1) !== (call.minSelections ?? 1)
              ? `〜${call.maxSelections}`
              : ''}件選択
          </legend>
          {#each call.choices ?? [] as choice, index (choice.index ?? index)}
            {const value = $derived(choice.index ?? index)}
            <label
              class="flex items-start gap-3 rounded-lg p-2 hover:bg-muted has-checked:bg-live-soft"
            >
              <input
                class="mt-1 shrink-0 accent-live"
                type={call.maxSelections === 1 ? 'radio' : 'checkbox'}
                name={`question-${call.approvalId}`}
                checked={selected.includes(value)}
                disabled={
                  call.maxSelections !== undefined &&
                  call.maxSelections > 1 &&
                  selected.length >= call.maxSelections &&
                  !selected.includes(value)
                }
                onchange={() => toggle(call, value)}
              />
              <span>
                {choice.label}<span class="block text-xs text-muted-foreground">
                  {choice.detail}
                </span>
              </span>
            </label>
          {/each}
        </fieldset>
        <Button
          class="self-start rounded-full"
          size="sm"
          disabled={busy || selected.length < (call.minSelections ?? 1)}
          onclick={() => void respond(call.approvalId, 'answer')}
        >
          回答する
        </Button>
      {:else}
        <div class="flex flex-wrap gap-2">
          <Button
            size="sm"
            class="rounded-full"
            disabled={busy}
            onclick={() => void respond(call.approvalId, 'approve')}
          >
            承認する
          </Button>
          <Button
            size="sm"
            class="rounded-full"
            disabled={busy}
            variant="secondary"
            onclick={() => void respond(call.approvalId, 'deny')}
          >
            拒否する
          </Button>
        </div>
      {/if}
    </section>
  {/each}
{/if}
{#if error}<p class="text-sm text-destructive" role="alert">{error}</p>{/if}
