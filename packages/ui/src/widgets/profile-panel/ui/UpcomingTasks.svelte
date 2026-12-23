<script lang="ts">
  import CalendarClock from '@lucide/svelte/icons/calendar-clock'
  import { formatRule, formatNextRun, taskLabel } from '#shared/lib/schedule.js'
  import { ExpandButton } from '#shared/ui/button/index.js'
  import { currentTasks } from '../model/profile.js'
  import type { ScheduledTaskView } from '@kodama/agents/protocol'

  let {
    tasks,
    now,
    expanded = $bindable(false),
  }: { tasks: readonly ScheduledTaskView[]; now: Date; expanded?: boolean } = $props()
  const id = $props.id()
  const shownTasks = $derived(currentTasks(tasks))
  const taskLimit = 2
  const FEW_RUNS = 10

  function runsLeft(task: ScheduledTaskView): number | undefined {
    if (task.rule.kind === 'once' || task.maxExecutions === undefined) return undefined
    const left = task.maxExecutions - (task.executions ?? 0)
    return left <= FEW_RUNS ? left : undefined
  }
</script>

<section aria-labelledby={`${id}-reservations`} class="flex flex-col gap-1 px-1">
  <h3 id={`${id}-reservations`} class="text-xs text-muted-foreground">予約</h3>
  {#if shownTasks.length}
    <ul class="flex flex-col divide-y">
      {#each expanded ? shownTasks : shownTasks.slice(0, taskLimit) as task (task.taskId)}
        {@const left = runsLeft(task)}
        <li class="flex items-start gap-2.5 py-2 text-sm">
          <CalendarClock
            class="mt-0.5 size-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
            strokeWidth={1.75}
          />
          <div class="flex min-w-0 flex-col gap-0.5 wrap-anywhere">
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
