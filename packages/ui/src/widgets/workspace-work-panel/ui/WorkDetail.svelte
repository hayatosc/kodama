<script lang="ts">
  import ArrowLeft from '@lucide/svelte/icons/arrow-left'
  import ChevronDown from '@lucide/svelte/icons/chevron-down'
  import ChevronLeft from '@lucide/svelte/icons/chevron-left'
  import ChevronRight from '@lucide/svelte/icons/chevron-right'
  import CircleCheck from '@lucide/svelte/icons/circle-check'
  import MessageSquare from '@lucide/svelte/icons/message-square'
  import { formatFailureReason } from '#shared/api/failure.js'
  import { Button } from '#shared/ui/button/index.js'
  import {
    followUpWork,
    pauseWork,
    resumeWork,
    retryWork,
    stopWork,
  } from '#widgets/app-shell/@x/workspace-work-panel.js'
  import WorkFileLinks from './WorkFileLinks.svelte'
  import WorkStatus from './WorkStatus.svelte'
  import type {
    AgentSummary,
    WorkspaceFileView,
    WorkspaceMessageView,
    WorkspaceWorkSummary,
    WorkProgressView,
  } from '@kodama/agents/protocol'

  let {
    workspaceId,
    detail,
    loadError,
    summary,
    agents,
    total,
    position,
    previousWork,
    nextWork,
    busy,
    error,
    operatorMessages,
    fileEpoch,
    onopenwork,
    onclose,
    onopenmessage,
    onselectfile,
    run,
  }: {
    workspaceId: string
    detail: WorkProgressView | undefined
    loadError: boolean
    summary: string | undefined
    agents: readonly AgentSummary[]
    total: number
    position: number
    previousWork: WorkspaceWorkSummary | undefined
    nextWork: WorkspaceWorkSummary | undefined
    busy: boolean
    error: string | undefined
    operatorMessages: readonly WorkspaceMessageView[]
    fileEpoch: string
    onopenwork: (workId: string | undefined) => void
    onclose: () => void
    onopenmessage: (messageId: string) => void
    onselectfile?: (file: WorkspaceFileView) => void
    run: (key: string, action: (id: string) => Promise<unknown>) => Promise<boolean>
  } = $props()

  let selectedInstruction = $state<{ workId: string; messageId: string }>()
  const instructions = $derived(
    operatorMessages.filter((message) => message.messageId !== detail?.sourceMessageId),
  )
  const instruction = $derived(
    selectedInstruction?.workId === detail?.workId
      ? instructions.find((item) => item.messageId === selectedInstruction?.messageId)
      : undefined,
  )
  function forward(mode: 'followUp' | 'steer'): void {
    if (!detail || !instruction) return
    const { workId } = detail
    const { messageId, content } = instruction
    void run(`${mode}:${workId}:${messageId}`, async (requestId) => {
      await followUpWork({ workspaceId, workId, requestId, content, mode })
      if (selectedInstruction?.workId === workId && selectedInstruction.messageId === messageId)
        selectedInstruction = undefined
    })
  }
</script>

<div class="flex items-center gap-1 border-b pb-2 text-muted-foreground">
  <Button
    variant="ghost"
    size="icon-sm"
    aria-label="作業一覧へ戻る"
    onclick={() => onopenwork(undefined)}
  >
    <ArrowLeft aria-hidden="true" />
  </Button>
  <span class="flex-1 text-xs">
    {position < 0 ? '作業' : `${total}件中 ${position + 1}件目`}
  </span>
  <Button
    variant="ghost"
    size="icon-sm"
    aria-label="前の作業"
    aria-disabled={!previousWork}
    onclick={() => previousWork && onopenwork(previousWork.workId)}
  >
    <ChevronLeft aria-hidden="true" />
  </Button>
  <Button
    variant="ghost"
    size="icon-sm"
    aria-label="次の作業"
    aria-disabled={!nextWork}
    onclick={() => nextWork && onopenwork(nextWork.workId)}
  >
    <ChevronRight aria-hidden="true" />
  </Button>
  <Button variant="ghost" size="icon-sm" aria-label="会話へ戻る" onclick={onclose}>
    <MessageSquare aria-hidden="true" />
  </Button>
</div>
{#if detail === undefined && loadError}
  <p class="text-sm text-destructive" role="alert">
    この作業は表示できません。会話へ戻って状態を確認してください。
  </p>
{:else if detail === undefined}
  <p class="text-sm text-muted-foreground">作業を読み込んでいます…</p>
{:else}
  <section class="flex min-w-0 flex-col gap-3 px-1 wrap-anywhere">
    <div class="flex flex-col gap-2">
      <h2 class="text-lg/6 font-semibold tracking-tight">{detail.title}</h2>
      {#if summary}<p class="line-clamp-4 text-sm/6 whitespace-pre-wrap">{summary}</p>{/if}
      <p class="flex flex-wrap items-baseline gap-x-2 text-xs/5 text-muted-foreground">
        <WorkStatus status={detail.status} />
        <span>
          {agents.find((agent) => agent.agentId === detail.assigneeAgentId)?.displayName ??
            '担当者'}
        </span>
        <span>
          {new Date(detail.updatedAt).toLocaleString('ja-JP', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })}
          更新
        </span>
      </p>
    </div>
    <div class="flex flex-wrap gap-3 text-xs">
      <button class="hover:underline" onclick={onclose}>元の依頼を見る</button>
      {#if detail.reportMessageId}
        <button class="hover:underline" onclick={() => onopenmessage(detail.reportMessageId ?? '')}>
          完了報告を見る
        </button>
      {/if}
    </div>
    {#if detail.error}
      <p class="text-sm text-destructive">{formatFailureReason(detail.error)}</p>
    {/if}
    {#if detail.reportError}
      <p class="text-xs text-destructive">{formatFailureReason(detail.reportError)}</p>
    {/if}
    <div class="flex flex-wrap gap-2">
      {#if
        detail.status === 'running' ||
        detail.status === 'waiting_input' ||
        detail.status === 'waiting_approval'
      }
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onclick={() =>
            void run(`pause:${workspaceId}:${detail.workId}`, (requestId) =>
              pauseWork({ workspaceId, workId: detail.workId, requestId }),
            )
          }
        >
          一時停止
        </Button>
      {/if}
      {#if detail.status === 'paused'}
        <Button
          size="sm"
          disabled={busy}
          onclick={() =>
            void run(`resume:${workspaceId}:${detail.workId}:${detail.revision}`, (requestId) =>
              resumeWork({ workspaceId, workId: detail.workId, requestId }),
            )
          }
        >
          再開
        </Button>
      {/if}
      {#if detail.status === 'failed' && detail.retryable !== false}
        <Button
          size="sm"
          disabled={busy}
          onclick={() =>
            void run(`retry:${workspaceId}:${detail.workId}:${detail.revision}`, (requestId) =>
              retryWork({ workspaceId, workId: detail.workId, requestId }),
            )
          }
        >
          再試行
        </Button>
      {/if}
      {#if
        detail.status !== 'completed' && detail.status !== 'cancelled' && detail.status !== 'failed'
      }
        <Button
          size="sm"
          variant="destructive"
          disabled={busy}
          onclick={() =>
            void run(`stop:${workspaceId}:${detail.workId}`, (requestId) =>
              stopWork({ workspaceId, workId: detail.workId, requestId }),
            )
          }
        >
          中止
        </Button>
      {/if}
    </div>
    {#if error}<p class="text-xs text-destructive" role="alert">{error}</p>{/if}
  </section>

  {#key detail.workId}
    <details open class="group min-w-0 px-1 text-sm">
      <summary
        class="flex cursor-pointer list-none items-center gap-2 font-semibold [&::-webkit-details-marker]:hidden"
      >
        <ChevronDown class="size-4 -rotate-90 group-open:rotate-0" aria-hidden="true" />作業の流れ
      </summary>
      <ol class="mt-4 flex flex-col gap-4">
        {#each detail.history as step, index (index)}
          <li
            class="relative flex gap-3 not-last:before:absolute not-last:before:inset-s-2 not-last:before:top-5 not-last:before:-bottom-3 not-last:before:border-s"
          >
            <CircleCheck class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <div class="min-w-0 flex-1 wrap-anywhere">
              <p class="text-sm/5">
                {step.role === 'assistant'
                  ? '担当者からの報告'
                  : index === 0
                    ? '依頼を受け付けました'
                    : '追加の指示を受け付けました'}
              </p>
              {#if step.text !== detail.title && (step.text !== summary || step.text.length > 60)}
                <p class="mt-1 text-sm/6 whitespace-pre-wrap text-muted-foreground">
                  {step.text}
                </p>
              {/if}
            </div>
          </li>
        {/each}
        <li class="flex items-center gap-3 text-sm">
          <WorkStatus
            status={detail.status}
            label={
              detail.status === 'waiting_input'
                ? '会話で回答待ち'
                : detail.status === 'waiting_approval'
                  ? '会話で承認待ち'
                  : undefined
            }
          />
        </li>
      </ol>
    </details>
  {/key}
  {#if detail.status === 'running' || detail.status === 'waiting_input'}
    <details class="min-w-0 border-t px-1 pt-3 text-sm">
      <summary class="cursor-pointer">会話から追加で指示</summary>
      <select
        class="my-3 h-9 w-full rounded-md border bg-background px-2"
        aria-label="追加する発言"
        value={instruction?.messageId ?? ''}
        onchange={(event) =>
          (selectedInstruction = {
            workId: detail.workId,
            messageId: event.currentTarget.value,
          })
        }
      >
        <option value="">発言を選択</option>
        {#each instructions as message (message.messageId)}
          <option value={message.messageId}>
            {message.content.slice(0, 80)}
          </option>
        {/each}
      </select>
      <div class="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy || !instruction} onclick={() => forward('followUp')}>
          追加で指示
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={busy || !instruction}
          onclick={() => forward('steer')}
        >
          方針を変更
        </Button>
      </div>
    </details>
  {/if}

  <WorkFileLinks
    {workspaceId}
    workId={detail.workId}
    epoch={fileEpoch}
    heading="この作業のファイル"
    onselect={(file) => onselectfile?.(file)}
  />
{/if}
