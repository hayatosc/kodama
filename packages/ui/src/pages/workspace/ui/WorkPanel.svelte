<script lang="ts">
  import { goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import ArrowLeft from '@lucide/svelte/icons/arrow-left'
  import ChevronLeft from '@lucide/svelte/icons/chevron-left'
  import ChevronRight from '@lucide/svelte/icons/chevron-right'
  import CircleCheck from '@lucide/svelte/icons/circle-check'
  import MessageSquare from '@lucide/svelte/icons/message-square'
  import { Prose } from '#entities/message/index.js'
  import { answerWithin } from '#shared/api/answer-within.js'
  import { formatFailureReason, reasonOf } from '#shared/api/failure.js'
  import { readAgain } from '#shared/api/read-again.js'
  import { formatDayTime } from '#shared/lib/dates.js'
  import { useMount, watch } from '#shared/lib/effects/index.js'
  import { joinFacts } from '#shared/lib/facts.js'
  import { formatToolDisplayName } from '#shared/lib/mcp.js'
  import { preview } from '#shared/lib/preview.js'
  import { cn } from '#shared/lib/utils.js'
  import * as Accordion from '#shared/ui/accordion/index.js'
  import * as AlertDialog from '#shared/ui/alert-dialog/index.js'
  import { Button, ExpandButton } from '#shared/ui/button/index.js'
  import { Checkbox } from '#shared/ui/checkbox/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import * as Field from '#shared/ui/field/index.js'
  import { Folded } from '#shared/ui/folded/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { Loading } from '#shared/ui/loading/index.js'
  import * as Select from '#shared/ui/select/index.js'
  import { toast } from '#shared/ui/toast/index.js'
  import {
    controlWorkSchedule,
    createWorkSchedule,
    followUpWork,
    pauseWork,
    resumeWork,
    retryWork,
    startWork,
    stopWork,
    workProgress,
    workSchedules,
    workspaceFile,
  } from '../api/workspace.remote.js'
  import { hasRequestText } from '../model/direct-request.js'
  import { handlePlainLinkClick } from '../model/link-click.js'
  import {
    initialWorkAssignee,
    isWorkAssigneeAvailable,
    workAssigneeOnSourceChange,
  } from '../model/work-assignee.js'
  import { awaitsOperator } from '../model/work-view.js'
  import CredentialsLink from './CredentialsLink.svelte'
  import WorkFileLinks from './WorkFileLinks.svelte'
  import WorkStatusLabel from './WorkStatusLabel.svelte'
  import type { createWorkspaceRoomState } from '../model/room-state.svelte.js'
  import type {
    AgentSummary,
    WorkspaceFileView,
    WorkspaceMessageView,
    WorkspaceWorkSummary,
    WorkScheduleView,
  } from '@kodama/agents/protocol'
  import type { Snippet } from 'svelte'
  import type { SvelteMap } from 'svelte/reactivity'

  let {
    workspaceId,
    room,
    agents,
    works,
    selectedFile,
    onworksrefresh,
    actionRequests,
    listReady,
    layout,
    ondetailback,
    onscheduled,
    startRequest = $bindable(),
    files = [],
    startFiles = $bindable([]),
    onselectfile,
    prose,
  }: {
    workspaceId: string
    room: ReturnType<typeof createWorkspaceRoomState>
    agents: readonly AgentSummary[]
    works: readonly WorkspaceWorkSummary[]
    selectedFile?: WorkspaceFileView | undefined
    onworksrefresh: () => void | Promise<void>
    actionRequests: SvelteMap<string, string>
    listReady: boolean
    layout?: Snippet<[Snippet, boolean]>
    ondetailback?: () => void
    onscheduled?: () => void
    startRequest?: { messageId: string; memberId?: string } | undefined
    files?: readonly WorkspaceFileView[]
    startFiles?: string[]
    onselectfile?: (file: WorkspaceFileView) => void
    prose: Snippet<[string]>
  } = $props()
  const listedFiles = $derived(
    selectedFile === undefined || files.some((file) => file.fileId === selectedFile.fileId)
      ? files
      : [selectedFile, ...files],
  )
  // The room list returns to its first page on every file event, so look up chosen files it dropped.
  const unlistedFiles = $derived(
    startFiles
      .filter((id) => !listedFiles.some((file) => file.fileId === id))
      .map((fileId) => ({ fileId, query: workspaceFile({ workspaceId, fileId }) })),
  )
  const availableFiles = $derived([
    ...listedFiles,
    // A failed refresh keeps the last known file unless the service confirmed it is gone.
    ...unlistedFiles.flatMap(({ query }) =>
      query.current !== undefined && !fileGone(query.error) ? [query.current] : [],
    ),
  ])
  const usableFiles = $derived(availableFiles.filter(fileUsable))
  const unnamedFiles = $derived(
    unlistedFiles.filter(({ query }) => query.current === undefined && !fileGone(query.error)),
  )
  const filesLoading = $derived(unnamedFiles.length > 0)
  function refreshUnlistedFiles(): void {
    for (const { query } of unlistedFiles) void query.refresh().catch(() => undefined)
  }
  watch(() => room.filesEpoch, refreshUnlistedFiles)
  function fileGone(failure: unknown): boolean {
    return failure !== undefined && reasonOf(failure).includes('workspace_file_unavailable')
  }
  function fileUsable(file: WorkspaceFileView): boolean {
    return file.state === 'ready' && file.expiresAt > Date.now()
  }
  function fileUnavailable(fileId: string): boolean {
    const file = availableFiles.find((item) => item.fileId === fileId)
    if (file !== undefined) return !fileUsable(file)
    return unlistedFiles.some((item) => item.fileId === fileId && fileGone(item.query.error))
  }
  const MAX_INPUTS = 50
  const workTools = [
    'web_search',
    'web_fetch',
    'create_artifact',
    'execute_code',
    'read_artifact',
    'list_artifacts',
    'memory_search',
    'list_skills',
    'skill_read',
    'send_outbox',
    'current_time',
  ]
  const frequencies = [
    [60, '1時間ごと'],
    [360, '6時間ごと'],
    [1440, '毎日'],
    [10080, '毎週'],
  ] as const
  const firstRuns = [
    [1, '1分後'],
    [60, '1時間後'],
    [1440, '明日'],
    [10080, '1週間後'],
  ] as const
  function minutesLabel(options: readonly (readonly [number, string])[], minutes: number): string {
    return options.find(([value]) => value === minutes)?.[1] ?? `${minutes}分`
  }
  const selectedId = $derived(page.url.searchParams.get('work') ?? undefined)
  const detailQuery = $derived(
    selectedId === undefined ? undefined : workProgress({ workspaceId, workId: selectedId }),
  )
  const detail = $derived(detailQuery?.current)
  const needsAction = $derived(
    works.filter((work) => awaitsOperator(work.status) || work.status === 'failed'),
  )
  const active = $derived(
    works.filter(
      (work) => work.status === 'queued' || work.status === 'running' || work.status === 'paused',
    ),
  )
  const finished = $derived(
    works.filter((work) => work.status === 'completed' || work.status === 'cancelled'),
  )
  const operatorMessages = $derived(
    room.messages.filter((message) => message.actor.kind === 'operator' && hasRequestText(message)),
  )
  const activeMembers = $derived(
    (room.workspace?.members ?? []).filter((member) => {
      const agent = agents.find((item) => item.agentId === member.agentId)
      return agent?.kind === 'working' && agent.status === 'active'
    }),
  )
  let pendingAction = $state<string>()
  const busy = $derived(pendingAction !== undefined)
  const submitting = $derived(pendingAction?.startsWith('start:') === true)
  let error = $state<string | undefined>()
  let session = 0
  useMount(() => () => {
    session += 1
  })
  let startOpen = $state(false)
  let startSourceId = $state('')
  let startMemberId = $state('')
  let startAssigneeManual = $state(false)
  const sourceMessage = $derived(
    operatorMessages.find((message) => message.messageId === startSourceId),
  )
  const startTitle = $derived(defaultTitle(sourceMessage))
  let startTools = $state<string[]>([...workTools])
  let startFilterTools = $state(false)
  let startRecurring = $state(false)
  let startEveryMinutes = $state(1440)
  let startFirstOffsetMinutes = $state(60)
  let startMaxExecutions = $state<number | undefined>(100)
  const limitInvalid = $derived(
    startRecurring &&
      (startMaxExecutions === undefined ||
        !Number.isInteger(startMaxExecutions) ||
        startMaxExecutions < 1 ||
        startMaxExecutions > 100),
  )
  let startScheduledAt = $state<number | undefined>()
  let confirmStart = $state(false)
  const schedulesQuery = $derived(workSchedules({ workspaceId }))
  const schedules = $derived(schedulesQuery.current ?? [])
  function scheduleEnded(schedule: WorkScheduleView): boolean {
    return schedule.state === 'cancelled' || schedule.state === 'exhausted'
  }
  const openSchedules = $derived(schedules.filter((schedule) => !scheduleEnded(schedule)))
  const ENDED_LIMIT = 5
  let endedExpanded = $state(false)
  const ended = $derived(
    [
      ...finished.map((work) => ({ key: work.workId, updatedAt: work.updatedAt, work })),
      ...schedules.filter(scheduleEnded).map((schedule) => ({
        key: schedule.scheduleId,
        updatedAt: schedule.updatedAt,
        schedule,
      })),
    ].sort((a, b) => b.updatedAt - a.updatedAt),
  )
  let cancelling = $state.raw<WorkScheduleView>()
  let confirmingCancel = $state(false)
  function cancelSchedule({ scheduleId, updatedAt }: WorkScheduleView): void {
    void run(`schedule:${scheduleId}:${updatedAt}:cancel`, (requestId) =>
      controlWorkSchedule({ workspaceId, scheduleId, requestId, action: 'cancel' }),
    )
  }
  const scheduleStates: Record<WorkScheduleView['state'], string> = {
    active: '定期実行中',
    paused: '一時停止',
    suspended: '停止中',
    cancelled: '中止',
    exhausted: '完了',
  }
  function scheduleFrequency(seconds: number): string {
    if (seconds === 60) return '1分ごと'
    if (seconds === 3600) return '1時間ごと'
    if (seconds === 21600) return '6時間ごと'
    if (seconds === 86400) return '毎日'
    if (seconds === 604800) return '毎週'
    if (seconds % 3600 === 0) return `${seconds / 3600}時間ごと`
    if (seconds % 60 === 0) return `${seconds / 60}分ごと`
    return `${seconds}秒ごと`
  }
  const startMemberValid = $derived(isWorkAssigneeAvailable(startMemberId, activeMembers))
  const startValid = $derived(startTitle !== '' && startMemberValid)
  function followSource(): void {
    startMemberId = workAssigneeOnSourceChange({
      manual: startAssigneeManual,
      current: startMemberId,
      source: sourceMessage,
      activeMembers,
    })
  }
  const position = $derived(works.findIndex((work) => work.workId === selectedId))
  const previousWork = $derived(works[position - 1])
  const nextWork = $derived(position < 0 ? undefined : works[position + 1])
  const report = $derived(detail?.history.findLast((entry) => entry.role === 'assistant'))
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
  function closeDetail(): void {
    const target = detail?.sourceMessageId ?? detail?.reportMessageId
    if (target !== undefined) openMessage(target)
    else {
      openWork(undefined)
      ondetailback?.()
    }
  }
  watch(
    () => room.workEpoch,
    (epoch) => {
      if (epoch < 0) return
      if (detailQuery !== undefined) void detailQuery.refresh().catch(() => undefined)
      void schedulesQuery.refresh().catch(() => undefined)
    },
  )
  function openStartRequest({
    messageId,
    memberId,
  }: {
    messageId: string
    memberId?: string
  }): void {
    if (startOpen && submitting) return
    session += 1
    const message = operatorMessages.find((item) => item.messageId === messageId)
    startSourceId = message?.messageId ?? ''
    startMemberId =
      activeMembers.find((member) => member.agentId === memberId)?.agentId ??
      initialWorkAssignee(message, activeMembers)
    startAssigneeManual = false
    startTools = [...workTools]
    startFilterTools = false
    startRecurring = false
    startEveryMinutes = 1440
    startFirstOffsetMinutes = 60
    startMaxExecutions = 100
    startScheduledAt = undefined
    confirmStart = false
    error = undefined
    startOpen = true
    startRequest = undefined
  }
  watch(
    () => startRequest,
    (request) => {
      if (request === undefined) return
      queueMicrotask(() => openStartRequest(request))
    },
  )
  function setStartOpen(open: boolean): void {
    if (startOpen && submitting) return
    if (startOpen && !open) {
      confirmStart = false
      startFiles = []
      startScheduledAt = undefined
      error = undefined
    }
    startOpen = open
  }
  function requestId(key = 'default'): string {
    const existing = actionRequests.get(key)
    if (existing !== undefined) return existing
    const next = crypto.randomUUID()
    actionRequests.set(key, next)
    return next
  }
  function openWork(workId: string | undefined): void {
    selectedInstruction = undefined
    error = undefined
    void goto(
      workId === undefined
        ? resolve('/(workspace)/workspaces/[workspaceId]', { workspaceId })
        : resolve(`/(workspace)/workspaces/[workspaceId]?work=${encodeURIComponent(workId)}`, {
            workspaceId,
          }),
      { reset: false },
    )
  }
  function openMessage(messageId: string): void {
    ondetailback?.()
    void goto(
      resolve(`/(workspace)/workspaces/[workspaceId]?message=${encodeURIComponent(messageId)}`, {
        workspaceId,
      }),
      { reset: false },
    )
  }
  async function run(key: string, action: (id: string) => Promise<unknown>): Promise<boolean> {
    if (busy) return false
    pendingAction = key
    const activeSession = session
    error = undefined
    try {
      await answerWithin(action(requestId(key)))
      actionRequests.delete(key)
    } catch (failure) {
      if (activeSession !== session) {
        toast(
          key.startsWith('start:') ? '作業を依頼できませんでした' : '作業を操作できませんでした',
          { description: formatFailureReason(failure), variant: 'destructive' },
        )
        pendingAction = undefined
        return false
      }
      if (key.startsWith('resume:') || key.startsWith('retry:'))
        await detailQuery?.refresh().catch(() => undefined)
      const reason = reasonOf(failure)
      const inputUnavailable =
        reason.includes('workspace_file_unavailable') || reason.includes('work_inputs_unavailable')
      if (key.startsWith('start:') && reason.includes('work_schedule_start_expired')) {
        error = '初回の予定時刻が過ぎました。もう一度確認してください'
        confirmStart = false
        startScheduledAt = undefined
      } else if (inputUnavailable) {
        refreshUnlistedFiles()
        if (key.startsWith('start:')) {
          error = startRecurring
            ? 'ファイルが削除されたか、初回実行までに期限が切れます。ファイルを選び直すか、初回を早めてください'
            : 'ファイルが削除されたか、期限が切れました。ファイルを選び直してください'
          confirmStart = false
          startScheduledAt = undefined
        } else {
          error = '依頼に使用したファイルが削除または期限切れのため、再試行できません'
        }
      } else {
        error = formatFailureReason(failure)
      }
      pendingAction = undefined
      return false
    }
    await Promise.allSettled([
      Promise.resolve().then(() => onworksrefresh()),
      schedulesQuery.refresh(),
      ...(detailQuery === undefined ? [] : [detailQuery.refresh()]),
    ])
    pendingAction = undefined
    return true
  }
  function defaultTitle(message: WorkspaceMessageView | undefined): string {
    if (message === undefined) return ''
    return preview(message.content, 60) || '作業'
  }
  async function submitStart(): Promise<void> {
    const source = operatorMessages.find((message) => message.messageId === startSourceId)
    if (source === undefined || !startValid || filesLoading || limitInvalid) return
    const submitted = session
    const toolsKey = startFilterTools ? [...startTools].sort().join(',') : 'default'
    if (startFiles.length > MAX_INPUTS) {
      error = `添付できるファイルは${MAX_INPUTS}件までです。選択済みのファイルを外してください。`
      confirmStart = false
      return
    }
    const inputIds = [...startFiles].sort()
    if (inputIds.some(fileUnavailable)) {
      error =
        '選択したファイルは期限切れか削除されたため利用できません。初回実行までに期限切れになるファイルは添付できません'
      confirmStart = false
      startScheduledAt = undefined
      return
    }
    const schedule =
      startRecurring && startScheduledAt !== undefined && startMaxExecutions !== undefined
        ? {
            everySeconds: startEveryMinutes * 60,
            startAt: startScheduledAt,
            maxExecutions: startMaxExecutions,
          }
        : undefined
    if (startRecurring && !schedule) {
      error = '初回の予定時刻を確認してください'
      confirmStart = false
      return
    }
    const scheduleKey = schedule
      ? `:${schedule.everySeconds}:${schedule.maxExecutions}:${schedule.startAt}`
      : ''
    const key = `start:${workspaceId}:${source.messageId}:${startMemberId}:${toolsKey}:${inputIds.join(',')}${scheduleKey}`
    await run(key, async (id) => {
      if (schedule) {
        await createWorkSchedule({
          requestId: id,
          workspaceId,
          sourceMessageId: source.messageId,
          assigneeAgentId: startMemberId,
          title: startTitle,
          ...(startFilterTools ? { allowedTools: startTools } : {}),
          ...(inputIds.length > 0 ? { inputIds } : {}),
          ...schedule,
        })
        if (!startOpen || session !== submitted) return
        confirmStart = false
        startOpen = false
        startFiles = []
        startRequest = undefined
        onscheduled?.()
        if (page.url.searchParams.get('file') || selectedId !== undefined) openWork(undefined)
        return
      }
      const created = await startWork({
        requestId: id,
        workspaceId,
        sourceMessageId: source.messageId,
        assigneeAgentId: startMemberId,
        title: startTitle,

        ...(startFilterTools ? { allowedTools: startTools } : {}),
        ...(inputIds.length > 0 ? { inputIds } : {}),
      })
      if (!startOpen || session !== submitted) return
      confirmStart = false
      startOpen = false
      startFiles = []
      startRequest = undefined
      openWork(created.workId)
    })
  }
  function toggleTool(tool: string): void {
    startTools = startTools.includes(tool)
      ? startTools.filter((item) => item !== tool)
      : [...startTools, tool]
  }
</script>

{#snippet workRow(work: WorkspaceWorkSummary)}
  <li>
    <button
      type="button"
      class="flex w-full items-center gap-2 rounded-lg p-2 text-start hover:bg-muted"
      onclick={() => openWork(work.workId)}
    >
      <span class="min-w-0 flex-1">
        <span class="line-clamp-2 text-sm font-semibold wrap-anywhere">{work.title}</span>
        <span class="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
          <WorkStatusLabel status={work.status} />
          <span class="truncate">
            {agents.find((agent) => agent.agentId === work.assigneeAgentId)?.displayName ??
              '担当者'}
          </span>
          <time class="ms-auto shrink-0 tabular-nums">{formatDayTime(work.updatedAt)}</time>
        </span>
        {#if work.reportState === 'rejected'}
          <span class="block text-xs text-destructive">報告を投稿できませんでした</span>
        {/if}
      </span>
    </button>
  </li>
{/snippet}

{#snippet scheduleCard(schedule: WorkScheduleView)}
  <article class="flex min-w-0 flex-col gap-1.5 px-2 py-1 text-xs wrap-anywhere">
    <div class="flex items-start justify-between gap-2">
      <p class="min-w-0 font-semibold wrap-break-word">{schedule.title}</p>
      {#if schedule.state !== 'active'}
        <span
          class={cn(
            'shrink-0',
            schedule.state === 'suspended' ? 'text-running' : 'text-muted-foreground',
          )}
        >
          {scheduleStates[schedule.state]}
        </span>
      {/if}
    </div>
    <p class="text-muted-foreground">
      {joinFacts([
        `担当 ${
          room.workspace?.members.find((member) => member.agentId === schedule.assigneeAgentId)
            ?.displayName ?? 'メンバー'
        }`,
        scheduleFrequency(schedule.everySeconds),
      ])}
    </p>
    <p class="text-muted-foreground">
      {joinFacts([
        schedule.nextDue !== undefined && `次回 ${formatDayTime(schedule.nextDue)}`,
        `${schedule.executions}回実行（最大${schedule.maxExecutions}回）`,
      ])}
    </p>
    {#if schedule.latestWorkId}
      <a
        class="inline-flex items-center gap-1 self-start underline underline-offset-2"
        href={resolve(
          `/(workspace)/workspaces/[workspaceId]?work=${encodeURIComponent(schedule.latestWorkId)}`,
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
          <WorkStatusLabel status={schedule.latestWorkStatus} />
        {/if}
      </a>
    {/if}
    <div class="flex flex-wrap gap-2">
      {#if schedule.state === 'active'}
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onclick={() =>
            void run(`schedule:${schedule.scheduleId}:${schedule.updatedAt}:pause`, (requestId) =>
              controlWorkSchedule({
                workspaceId,
                scheduleId: schedule.scheduleId,
                requestId,
                action: 'pause',
              }),
            )
          }
        >
          一時停止
        </Button>
      {:else if schedule.state === 'paused' || schedule.state === 'suspended'}
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onclick={() =>
            void run(`schedule:${schedule.scheduleId}:${schedule.updatedAt}:resume`, (requestId) =>
              controlWorkSchedule({
                workspaceId,
                scheduleId: schedule.scheduleId,
                requestId,
                action: 'resume',
              }),
            )
          }
        >
          再開
        </Button>
      {/if}
      {#if !scheduleEnded(schedule)}
        <Button
          size="sm"
          variant="destructive"
          disabled={busy}
          aria-haspopup="dialog"
          onclick={() => {
            cancelling = schedule
            confirmingCancel = true
          }}
        >
          中止
        </Button>
      {/if}
    </div>
  </article>
{/snippet}

{@render requestDialog()}
{#if page.url.searchParams.get('file')}{:else if layout}
  {@render layout(content, startOpen)}
{:else}
  {@render content()}
{/if}

{#snippet content()}
  <div class="flex min-w-0 shrink-0 flex-col gap-4 px-1">
    {#if selectedId !== undefined}
      <div class="flex items-center gap-1 border-b pb-2 text-muted-foreground">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="作業一覧へ戻る"
          onclick={() => openWork(undefined)}
        >
          <ArrowLeft aria-hidden="true" />
        </Button>
        <span class="flex-1 text-xs">
          {position < 0 ? '作業' : `${works.length}件中 ${position + 1}件目`}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="前の作業"
          aria-disabled={!previousWork}
          onclick={() => previousWork && openWork(previousWork.workId)}
        >
          <ChevronLeft aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="次の作業"
          aria-disabled={!nextWork}
          onclick={() => nextWork && openWork(nextWork.workId)}
        >
          <ChevronRight aria-hidden="true" />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="会話へ戻る" onclick={closeDetail}>
          <MessageSquare aria-hidden="true" />
        </Button>
      </div>
      {#if detail === undefined && detailQuery?.error}
        <p class="text-sm text-destructive" role="alert">
          この作業は表示できません。会話へ戻って状態を確認してください。
        </p>
      {:else if detail === undefined}
        <Loading
          label="作業を読み込んでいます…"
          onretry={() => detailQuery && readAgain(detailQuery)}
        />
      {:else}
        <section class="flex min-w-0 flex-col gap-3 px-1 wrap-anywhere">
          <div class="flex flex-col gap-2">
            <h2 class="text-lg/6 font-semibold tracking-tight">{detail.title}</h2>
            {#if report}
              <Folded class="max-h-80">
                <Prose class="text-sm/6">{@render prose(report.text)}</Prose>
              </Folded>
            {:else if detail.context && detail.context !== detail.title}
              <p class="line-clamp-4 text-sm/6 whitespace-pre-wrap">{detail.context}</p>
            {/if}
            <p class="flex flex-wrap items-baseline gap-x-2 text-xs/5 text-muted-foreground">
              <WorkStatusLabel status={detail.status} />
              <span>
                {agents.find((agent) => agent.agentId === detail.assigneeAgentId)?.displayName ??
                  '担当者'}
              </span>
              <span>
                {formatDayTime(detail.updatedAt)}
                更新
              </span>
            </p>
          </div>
          <div class="flex flex-wrap gap-3 text-xs">
            <button class="hover:underline" onclick={closeDetail}>元の依頼を見る</button>
            {#if detail.reportMessageId}
              <button
                class="hover:underline"
                onclick={() => openMessage(detail.reportMessageId ?? '')}
              >
                完了報告を見る
              </button>
            {/if}
          </div>
          {#if detail.error}
            <p class="text-sm text-destructive">{formatFailureReason(detail.error)}</p>
            <CredentialsLink failure={detail.error} />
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
                  void run(
                    `resume:${workspaceId}:${detail.workId}:${detail.revision}`,
                    (requestId) => resumeWork({ workspaceId, workId: detail.workId, requestId }),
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
                  void run(
                    `retry:${workspaceId}:${detail.workId}:${detail.revision}`,
                    (requestId) => retryWork({ workspaceId, workId: detail.workId, requestId }),
                  )
                }
              >
                再試行
              </Button>
            {/if}
            {#if
              detail.status !== 'completed' &&
              detail.status !== 'cancelled' &&
              detail.status !== 'failed'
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
          <Accordion.Item open class="min-w-0 border-b-0 px-1 text-sm">
            <Accordion.Trigger class="cursor-pointer">作業の流れ</Accordion.Trigger>
            <ol class="mt-2 flex flex-col gap-4">
              {#each detail.history as step, index (index)}
                <li
                  class="relative flex gap-3 not-last:before:absolute not-last:before:inset-s-2 not-last:before:top-5 not-last:before:-bottom-3 not-last:before:border-s"
                >
                  <CircleCheck
                    class="mt-0.5 size-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <div class="min-w-0 flex-1 wrap-anywhere">
                    <p class="text-sm/5">
                      {step.role === 'assistant'
                        ? '担当者からの報告'
                        : index === 0
                          ? '依頼を受け付けました'
                          : '追加の指示を受け付けました'}
                    </p>
                    {#if step.text !== detail.title && step !== report}
                      <div class="mt-1 text-sm/6 text-muted-foreground">
                        {#if step.role === 'assistant'}
                          <Prose class="text-sm/6">{@render prose(step.text)}</Prose>
                        {:else}
                          <p class="whitespace-pre-wrap">{step.text}</p>
                        {/if}
                      </div>
                    {/if}
                  </div>
                </li>
              {/each}
              <li class="flex items-center gap-3 text-sm">
                <WorkStatusLabel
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
          </Accordion.Item>
        {/key}
        {#if detail.status === 'running' || detail.status === 'waiting_input'}
          <Accordion.Item class="min-w-0 border-t border-b-0 px-1 pt-1 text-sm">
            <Accordion.Trigger class="cursor-pointer">会話から追加で指示</Accordion.Trigger>
            <Select.Root
              class="my-3 w-full"
              aria-label="追加する発言"
              value={instruction?.messageId ?? ''}
              onchange={(event) =>
                (selectedInstruction = {
                  workId: detail.workId,
                  messageId: event.currentTarget.value,
                })
              }
            >
              <Select.Item value="">発言を選択</Select.Item>
              {#each instructions as message (message.messageId)}
                <Select.Item value={message.messageId}>
                  {preview(message.content)}
                </Select.Item>
              {/each}
            </Select.Root>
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
          </Accordion.Item>
        {/if}

        <WorkFileLinks
          {workspaceId}
          workId={detail.workId}
          epoch={room.workFileEpoch(detail.workId)}
          heading="この作業のファイル"
          onselect={(file) => onselectfile?.(file)}
        />
      {/if}
    {:else}
      <section class="flex items-center justify-between gap-2">
        <h2 class="text-xs font-normal text-muted-foreground">作業</h2>
        <Button
          size="sm"
          variant="secondary"
          disabled={room.workspace?.status !== 'active'}
          onclick={() => {
            startFiles = []
            openStartRequest({ messageId: operatorMessages.at(-1)?.messageId ?? '' })
          }}
        >
          作業を依頼
        </Button>
      </section>
      {#if error}<p class="text-xs text-destructive" role="alert">{error}</p>{/if}
      {#if needsAction.length > 0}
        <section class="flex flex-col gap-2">
          <h3 class="text-xs font-semibold">対応が必要</h3>
          <ul class="flex flex-col gap-2">
            {#each needsAction as work (work.workId)}{@render workRow(work)}{/each}
          </ul>
        </section>
      {/if}
      {#if schedulesQuery.error && schedulesQuery.current === undefined}
        <p class="text-xs text-destructive" role="alert">
          定期実行を読み込めませんでした。時間をおいて再読み込みしてください。
        </p>
      {/if}
      {#if
        listReady &&
        works.length === 0 &&
        schedulesQuery.current?.length === 0 &&
        !schedulesQuery.error
      }
        <p class="text-sm text-muted-foreground">
          まだ作業はありません。自分の発言から作業を依頼できます。
        </p>
      {:else if listReady && works.length === 0 && schedules.length > 0}
        <p class="text-sm text-muted-foreground">まだ実行された作業はありません。</p>
      {/if}
      {#if active.length > 0}
        <section class="flex flex-col gap-2">
          <h3 class="text-xs text-muted-foreground">進行中</h3>
          <ul class="flex flex-col gap-2">
            {#each active as work (work.workId)}{@render workRow(work)}{/each}
          </ul>
        </section>
      {/if}
      {#if openSchedules.length > 0}
        <section class="flex flex-col gap-2">
          <h3 class="text-xs text-muted-foreground">定期実行</h3>
          {#each openSchedules as schedule (schedule.scheduleId)}
            {@render scheduleCard(schedule)}
          {/each}
        </section>
      {/if}
      {#if ended.length > 0}
        <section class="flex flex-col gap-2">
          <h3 class="text-xs text-muted-foreground">終了</h3>
          <ul class="flex flex-col gap-2">
            {#each endedExpanded ? ended : ended.slice(0, ENDED_LIMIT) as item (item.key)}
              {#if 'work' in item}
                {@render workRow(item.work)}
              {:else}
                <li>
                  {@render scheduleCard(item.schedule)}
                </li>
              {/if}
            {/each}
          </ul>
          {#if ended.length > ENDED_LIMIT}
            <ExpandButton
              bind:expanded={endedExpanded}
              class="w-full text-muted-foreground"
              expandLabel={`ほか${ended.length - ENDED_LIMIT}件の終了した作業を表示`}
              collapseLabel="終了した作業を折りたたむ"
            />
          {/if}
        </section>
      {/if}
    {/if}
  </div>

  <AlertDialog.Root bind:open={confirmingCancel}>
    {#if cancelling}
      {const schedule = $derived(cancelling)}
      <AlertDialog.Content onclose={() => (cancelling = undefined)}>
        <AlertDialog.Header>
          <AlertDialog.Title>この定期依頼を中止しますか？</AlertDialog.Title>
          <AlertDialog.Description class="wrap-anywhere">
            「{preview(schedule.title, 60)}」は今後実行されません。中止した依頼は再開できません。
          </AlertDialog.Description>
        </AlertDialog.Header>
        <AlertDialog.Footer>
          <AlertDialog.Cancel>キャンセル</AlertDialog.Cancel>
          <AlertDialog.Action variant="destructive" onclick={() => cancelSchedule(schedule)}>
            定期依頼を中止
          </AlertDialog.Action>
        </AlertDialog.Footer>
      </AlertDialog.Content>
    {/if}
  </AlertDialog.Root>
{/snippet}

{#snippet removableFile(fileId: string, label: string)}
  <Field.Root orientation="horizontal">
    <Checkbox
      checked
      onchange={() => (startFiles = startFiles.filter((value) => value !== fileId))}
    />
    <Field.Label class="text-muted-foreground">{label}</Field.Label>
  </Field.Root>
{/snippet}

{#snippet requestDialog()}
  <Dialog.Root bind:open={() => startOpen, setStartOpen}>
    <Dialog.Content closedby={submitting ? 'none' : 'any'} showCloseButton={!submitting}>
      <Dialog.Header><Dialog.Title>作業を依頼</Dialog.Title></Dialog.Header>
      {#if !confirmStart}
        <div class="-mx-1 flex min-h-0 flex-col gap-4 overflow-y-auto px-1">
          <Field.Group class="gap-4">
            <Field.Root>
              <Field.Label>元の発言</Field.Label>
              <Select.Root class="w-full" bind:value={startSourceId} onchange={followSource}>
                {#each operatorMessages as message (message.messageId)}
                  <Select.Item value={message.messageId}>{preview(message.content)}</Select.Item>
                {/each}
              </Select.Root>
              {#if startSourceId === ''}
                <Field.Description>
                  元の発言がありません。先に会話で依頼内容を送信してください。
                </Field.Description>
              {/if}
            </Field.Root>
            {#if sourceMessage && preview(sourceMessage.content) !== sourceMessage.content}
              <div class="rounded-lg bg-muted px-3 py-2 text-sm">
                <Folded class="max-h-30 wrap-anywhere whitespace-pre-wrap">
                  {sourceMessage.content}
                </Folded>
              </div>
            {/if}
            <Field.Root>
              <Field.Label>担当メンバー</Field.Label>
              <Select.Root
                class="w-full"
                bind:value={startMemberId}
                onchange={() => (startAssigneeManual = true)}
              >
                {#if !startMemberValid}
                  <Select.Item value={startMemberId} disabled>担当を選んでください</Select.Item>
                {/if}
                {#each activeMembers as member (member.agentId)}
                  <Select.Item value={member.agentId}>{member.displayName}</Select.Item>
                {/each}
              </Select.Root>
            </Field.Root>
          </Field.Group>
          <div class="flex flex-col">
            <Field.Root orientation="horizontal">
              <Checkbox bind:checked={startFilterTools} />
              <Field.Content>
                <Field.Label>使える操作を絞る</Field.Label>
                <Field.Description>
                  オフのときは、作業で使える操作をすべて許可します
                </Field.Description>
              </Field.Content>
            </Field.Root>
            {#if startFilterTools}
              <Field.Set class="gap-0 ps-7">
                <Field.Legend class="sr-only">許可する操作</Field.Legend>
                {#each workTools as tool (tool)}
                  <Field.Root orientation="horizontal">
                    <Checkbox
                      checked={startTools.includes(tool)}
                      onchange={() => toggleTool(tool)}
                    />
                    <Field.Label>{formatToolDisplayName(tool)}</Field.Label>
                  </Field.Root>
                {/each}
              </Field.Set>
            {/if}
            <Field.Root orientation="horizontal">
              <Checkbox bind:checked={startRecurring} />
              <Field.Label>繰り返し依頼する</Field.Label>
            </Field.Root>
          </div>
          {#if startRecurring}
            <div class="grid grid-cols-2 gap-3">
              <Field.Root>
                <Field.Label>頻度</Field.Label>
                <Select.Root class="w-full" bind:value={startEveryMinutes}>
                  {#each frequencies as [value, label] (value)}
                    <Select.Item {value}>{label}</Select.Item>
                  {/each}
                </Select.Root>
              </Field.Root>
              <Field.Root>
                <Field.Label>初回</Field.Label>
                <Select.Root class="w-full" bind:value={startFirstOffsetMinutes}>
                  {#each firstRuns as [value, label] (value)}
                    <Select.Item {value}>{label}</Select.Item>
                  {/each}
                </Select.Root>
              </Field.Root>
              <Field.Root>
                <Field.Label>実行上限</Field.Label>
                <Input
                  type="number"
                  min={1}
                  max={100}
                  required
                  bind:value={startMaxExecutions}
                  aria-invalid={limitInvalid}
                />
                {#if limitInvalid}
                  <Field.Error message="1〜100の整数で入力してください。" />
                {/if}
              </Field.Root>
            </div>
          {/if}
          {#if usableFiles.length > 0 || startFiles.length > 0}
            <Field.Set class="gap-0">
              <Field.Legend>ファイルを添付</Field.Legend>
              {#if startFiles.length >= MAX_INPUTS}
                <p class="text-xs text-muted-foreground" role="status">
                  添付できるのは{MAX_INPUTS}件までです。追加するには、どれかを外してください。
                </p>
              {/if}
              {#each usableFiles as file (file.fileId)}
                <Field.Root orientation="horizontal">
                  <Checkbox
                    checked={startFiles.includes(file.fileId)}
                    disabled={!startFiles.includes(file.fileId) && startFiles.length >= MAX_INPUTS}
                    onchange={() =>
                      (startFiles = startFiles.includes(file.fileId)
                        ? startFiles.filter((id) => id !== file.fileId)
                        : [...startFiles, file.fileId])
                    }
                  />
                  <Field.Label class="min-w-0 wrap-anywhere">{file.filename}</Field.Label>
                </Field.Root>
              {/each}
              {#each unnamedFiles as { fileId, query } (fileId)}
                {@render removableFile(
                  fileId,
                  query.error === undefined
                    ? 'ファイル名を確認しています'
                    : 'ファイル名を取得できませんでした',
                )}
              {/each}
              {#if unnamedFiles.some(({ query }) => query.error !== undefined)}
                <Button size="sm" variant="ghost" class="self-start" onclick={refreshUnlistedFiles}>
                  ファイル名を再取得
                </Button>
              {/if}
              {#each startFiles.filter(fileUnavailable) as fileId, index (fileId)}
                {@render removableFile(
                  fileId,
                  `利用できないファイル ${index + 1}（削除または期限切れ）`,
                )}
              {/each}
              {#if
                startFiles.length > 0 && startFilterTools && !startTools.includes('read_artifact')
              }
                <p class="text-xs text-destructive" role="status">
                  「{formatToolDisplayName(
                    'read_artifact',
                  )}」を許可しないと、担当メンバーは添付ファイルを読めません。
                </p>
              {/if}
            </Field.Set>
          {/if}
        </div>
        {#if error}<p class="text-sm text-destructive" role="alert">{error}</p>{/if}
        <Dialog.Footer>
          {#if startRecurring}
            <Button
              disabled={!startValid || limitInvalid || filesLoading}
              onclick={() => {
                startScheduledAt ??= Date.now() + startFirstOffsetMinutes * 60_000
                error = undefined
                confirmStart = true
              }}
            >
              確認へ
            </Button>
          {:else}
            <Button
              disabled={busy || !startValid || filesLoading}
              onclick={() => void submitStart()}
            >
              {submitting ? '依頼中…' : '依頼する'}
            </Button>
          {/if}
        </Dialog.Footer>
      {:else}
        <div
          class="-mx-1 flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto p-1 text-sm wrap-anywhere"
        >
          <p class="font-semibold">次の内容で依頼しますか？</p>
          <p>
            担当:
            {
              room.workspace?.members.find((member) => member.agentId === startMemberId)
                ?.displayName
            }
          </p>
          {#if sourceMessage?.content !== startTitle}
            <p class="wrap-anywhere">作業名: {startTitle}</p>
          {/if}
          <div class="flex flex-col gap-1">
            <p>元の依頼:</p>
            <div class="rounded-lg bg-muted px-3 py-2">
              <Folded class="max-h-40 wrap-anywhere whitespace-pre-wrap">
                {sourceMessage?.content}
              </Folded>
            </div>
          </div>
          <p>
            添付ファイル:
            {startFiles.length === 0
              ? 'なし'
              : startFiles
                  .map(
                    (id) =>
                      availableFiles.find((file) => file.fileId === id)?.filename ??
                      'ファイル名未確認',
                  )
                  .join('、')}
          </p>
          <p>
            許可する操作:
            {startFilterTools
              ? startTools.length === 0
                ? 'なし'
                : startTools.map((tool) => formatToolDisplayName(tool)).join('、')
              : '既定の範囲'}
          </p>
          <p>
            繰り返し:
            {minutesLabel(frequencies, startEveryMinutes)}
            （初回
            {minutesLabel(firstRuns, startFirstOffsetMinutes)}
            {startScheduledAt === undefined ? '' : `（${formatDayTime(startScheduledAt)}）`}
            、上限 {startMaxExecutions} 回）
          </p>
          {#if startFiles.length > 0}
            <p class="text-xs text-muted-foreground">
              初回実行までに期限切れになるファイルは添付できません。
            </p>
          {/if}
          {#if error}<p class="text-xs text-destructive" role="alert">{error}</p>{/if}
          {#if !startValid}
            <p class="text-xs text-destructive" role="alert">
              元の発言か担当メンバーが使えなくなりました。戻って選び直してください。
            </p>
          {/if}
          <Dialog.Footer>
            <Button
              variant="ghost"
              disabled={busy}
              onclick={() => {
                startScheduledAt = undefined
                confirmStart = false
              }}
            >
              戻る
            </Button>
            <Button
              disabled={busy || !startValid || filesLoading}
              onclick={() => void submitStart()}
            >
              {submitting ? '依頼中…' : '定期依頼を送る'}
            </Button>
          </Dialog.Footer>
        </div>
      {/if}
    </Dialog.Content>
  </Dialog.Root>
{/snippet}
