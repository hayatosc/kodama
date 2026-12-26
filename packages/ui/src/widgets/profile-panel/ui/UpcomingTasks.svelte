<script lang="ts">
  import CalendarClock from '@lucide/svelte/icons/calendar-clock'
  import Pause from '@lucide/svelte/icons/pause'
  import Play from '@lucide/svelte/icons/play'
  import X from '@lucide/svelte/icons/x'
  import { tick } from 'svelte'
  import { formatRule, formatNextRun, taskLabel } from '#shared/lib/schedule.js'
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { Button, ExpandButton } from '#shared/ui/button/index.js'
  import { currentTasks, reservationMoves, type ReservationMove } from '../model/profile.js'
  import type { ScheduledTaskView } from '@kodama/agents/protocol'

  let {
    tasks,
    now,
    onmanage,
    expanded = $bindable(false),
  }: {
    tasks: readonly ScheduledTaskView[]
    now: Date
    onmanage?: ((taskId: string, operation: ReservationMove) => Promise<void>) | undefined
    expanded?: boolean
  } = $props()
  const id = $props.id()
  const shownTasks = $derived(currentTasks(tasks))
  const taskLimit = 2
  const FEW_RUNS = 10

  function runsLeft(task: ScheduledTaskView): number | undefined {
    if (task.rule.kind === 'once' || task.maxExecutions === undefined) return undefined
    const left = task.maxExecutions - (task.executions ?? 0)
    return left <= FEW_RUNS ? left : undefined
  }

  let heading: HTMLHeadingElement | undefined = $state()
  let busy = $state<string>()
  let cancelling = $state<ScheduledTaskView>()
  let confirming = $state(false)

  async function manage(
    task: ScheduledTaskView,
    operation: ReservationMove,
    trigger?: HTMLElement,
  ): Promise<void> {
    if (!onmanage || busy) return
    busy = task.taskId
    try {
      await onmanage(task.taskId, operation)
    } finally {
      busy = undefined
      await tick()
      if (document.activeElement === document.body)
        (trigger?.isConnected ? trigger : heading)?.focus({ preventScroll: true })
    }
  }
</script>

<section aria-labelledby={`${id}-reservations`} class="flex flex-col gap-1 px-1">
  <h3
    bind:this={heading}
    tabindex="-1"
    id={`${id}-reservations`}
    class="text-xs font-normal text-muted-foreground"
  >
    予約
  </h3>
  {#if shownTasks.length}
    <ul class="flex flex-col divide-y">
      {#each expanded ? shownTasks : shownTasks.slice(0, taskLimit) as task (task.taskId)}
        {const left = $derived(runsLeft(task))}
        <li class="flex items-start gap-2.5 py-2 text-sm">
          <CalendarClock
            class="mt-0.5 size-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
            strokeWidth={1.75}
          />
          <div class="flex min-w-0 flex-1 flex-col gap-0.5 wrap-anywhere">
            <span class="font-semibold" title={task.title ?? task.instruction}>
              {taskLabel(task)}
            </span>
            <span class="text-xs text-muted-foreground">
              {#if task.state === 'paused'}
                停止中 · {formatRule(task.rule)}
              {:else if task.nextDue !== undefined}
                <span>次回の実行</span>
                <time class="tabular-nums" datetime={new Date(task.nextDue).toISOString()}>
                  {formatNextRun(task.nextDue, now)}
                </time>
                {#if task.rule.kind === 'once'}
                  · 1回のみ
                {:else}
                  <span class="block">{formatRule(task.rule)}</span>
                {/if}
              {:else}
                {formatRule(task.rule)}
              {/if}
              {#if left !== undefined}
                <span class="block">あと{left}回で終了</span>
              {/if}
            </span>
          </div>
          {#if onmanage}
            <div class="flex shrink-0">
              {#each
                reservationMoves(task, now.getTime()) as move (move === 'cancel' ? move : 'toggle')
              }
                {const label = $derived(
                  move === 'pause' ? '停止' : move === 'resume' ? '再開' : '取り消す',
                )}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  class="text-muted-foreground"
                  aria-label={`${taskLabel(task)}を${label}`}
                  title={label}
                  aria-busy={busy === task.taskId}
                  aria-haspopup={move === 'cancel' ? 'dialog' : undefined}
                  onclick={(event: MouseEvent & { currentTarget: HTMLElement }) => {
                    if (move !== 'cancel') return void manage(task, move, event.currentTarget)
                    cancelling = task
                    confirming = true
                  }}
                >
                  {#if move === 'pause'}
                    <Pause class="size-4" aria-hidden="true" strokeWidth={1.75} />
                  {:else if move === 'resume'}
                    <Play class="size-4" aria-hidden="true" strokeWidth={1.75} />
                  {:else}
                    <X class="size-4" aria-hidden="true" strokeWidth={1.75} />
                  {/if}
                </Button>
              {/each}
            </div>
          {/if}
        </li>
      {/each}
    </ul>
    {#if shownTasks.length > taskLimit}
      <ExpandButton
        bind:expanded
        class="w-full text-muted-foreground"
        expandLabel={`ほか${shownTasks.length - taskLimit}件の予約を表示`}
        collapseLabel="予約を折りたたむ"
      />
    {/if}
  {:else}
    <p class="text-sm text-muted-foreground">予約はありません</p>
  {/if}
</section>

<AlertDialog.Root bind:open={confirming}>
  {#if cancelling}
    {const task = $derived(cancelling)}
    <AlertDialog.Content onclose={() => (cancelling = undefined)}>
      <AlertDialog.Header>
        <AlertDialog.Title>この予約を取り消しますか？</AlertDialog.Title>
        <AlertDialog.Description>
          「{taskLabel(task)}」は今後実行されません。取り消した予約は元に戻せません。
        </AlertDialog.Description>
      </AlertDialog.Header>
      <AlertDialog.Footer>
        <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
        <AlertDialog.Action variant="destructive" onclick={() => void manage(task, 'cancel')}>
          予約を取り消す
        </AlertDialog.Action>
      </AlertDialog.Footer>
    </AlertDialog.Content>
  {/if}
</AlertDialog.Root>
