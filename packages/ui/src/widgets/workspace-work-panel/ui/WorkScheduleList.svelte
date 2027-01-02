<script lang="ts">
  import { resolve } from '$app/paths'
  import { handlePlainLinkClick } from '#shared/lib/link-click.js'
  import { cn } from '#shared/lib/utils.js'
  import { Button } from '#shared/ui/button/index.js'
  import WorkStatus from './WorkStatus.svelte'
  import type { WorkspaceMemberView, WorkScheduleView } from '@kodama/agents/protocol'

  let {
    workspaceId,
    schedules,
    members,
    busy,
    oncontrol,
    openWork,
  }: {
    workspaceId: string
    schedules: readonly WorkScheduleView[]
    members: readonly WorkspaceMemberView[] | undefined
    busy: boolean
    oncontrol: (schedule: WorkScheduleView, action: 'pause' | 'resume' | 'cancel') => void
    openWork: (workId: string) => void
  } = $props()

  const states: Record<WorkScheduleView['state'], string> = {
    active: '定期実行中',
    paused: '一時停止',
    suspended: '停止中',
    cancelled: '中止',
    exhausted: '完了',
  }

  function frequency(seconds: number): string {
    if (seconds === 60) return '1分ごと'
    if (seconds === 3600) return '1時間ごと'
    if (seconds === 21600) return '6時間ごと'
    if (seconds === 86400) return '毎日'
    if (seconds === 604800) return '毎週'
    if (seconds % 3600 === 0) return `${seconds / 3600}時間ごと`
    if (seconds % 60 === 0) return `${seconds / 60}分ごと`
    return `${seconds}秒ごと`
  }

  function date(value: number | undefined): string {
    return value === undefined
      ? '—'
      : new Date(value).toLocaleString('ja-JP', {
          month: 'numeric',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
  }
</script>

<section class="flex flex-col gap-2">
  <h3 class="text-xs text-muted-foreground">定期実行</h3>
  {#each schedules as schedule (schedule.scheduleId)}
    <article class="flex min-w-0 flex-col gap-1.5 rounded-lg border p-2.5 text-xs wrap-anywhere">
      <div class="flex items-start justify-between gap-2">
        <p class="min-w-0 font-semibold wrap-break-word">{schedule.title}</p>
        <span
          class={cn(
            'shrink-0',
            schedule.state === 'suspended' ? 'text-running' : 'text-muted-foreground',
          )}
        >
          {states[schedule.state]}
        </span>
      </div>
      <p class="text-muted-foreground">
        担当:
        {members?.find((member) => member.agentId === schedule.assigneeAgentId)?.displayName ??
          'メンバー'}
        ・{frequency(schedule.everySeconds)}
      </p>
      <p class="text-muted-foreground">
        次回: {date(schedule.nextDue)}・{schedule.executions}/{schedule.maxExecutions} 回
      </p>
      {#if schedule.latestWorkId}
        <a
          class="inline-flex items-center gap-1 self-start underline underline-offset-2"
          href={resolve(
            `/(app)/workspaces/[workspaceId]?work=${encodeURIComponent(schedule.latestWorkId)}`,
            { workspaceId },
          )}
          onclick={(event) =>
            handlePlainLinkClick(event, () => openWork(schedule.latestWorkId ?? ''))
          }
        >
          最新の結果:
          {#if schedule.latestWorkStatus === undefined}
            確認中
          {:else}
            <WorkStatus status={schedule.latestWorkStatus} />
          {/if}
        </a>
      {/if}
      <div class="flex flex-wrap gap-2">
        {#if schedule.state === 'active'}
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onclick={() => oncontrol(schedule, 'pause')}
          >
            一時停止
          </Button>
        {:else if schedule.state === 'paused' || schedule.state === 'suspended'}
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onclick={() => oncontrol(schedule, 'resume')}
          >
            再開
          </Button>
        {/if}
        {#if schedule.state !== 'cancelled' && schedule.state !== 'exhausted'}
          <Button
            size="sm"
            variant="destructive"
            disabled={busy}
            onclick={() => oncontrol(schedule, 'cancel')}
          >
            中止
          </Button>
        {/if}
      </div>
    </article>
  {/each}
</section>
