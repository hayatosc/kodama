<script module lang="ts">
  import CircleAlert from '@lucide/svelte/icons/circle-alert'
  import CircleCheck from '@lucide/svelte/icons/circle-check'
  import CirclePause from '@lucide/svelte/icons/circle-pause'
  import CircleSlash from '@lucide/svelte/icons/circle-slash'
  import Clock from '@lucide/svelte/icons/clock'
  import LoaderCircle from '@lucide/svelte/icons/loader-circle'
  import MessageCircleQuestionMark from '@lucide/svelte/icons/message-circle-question-mark'
  import ShieldQuestionMark from '@lucide/svelte/icons/shield-question-mark'
  import { cn } from '#shared/lib/utils.js'
  import type { WorkStatus } from '@kodama/agents/protocol'

  const statuses = {
    queued: { label: '待機中', icon: Clock, color: 'text-muted-foreground' },
    running: { label: '進行中', icon: LoaderCircle, color: 'text-muted-foreground icon:text-live' },
    waiting_input: {
      label: '質問あり',
      icon: MessageCircleQuestionMark,
      color: 'text-foreground icon:text-live',
    },
    waiting_approval: {
      label: '承認待ち',
      icon: ShieldQuestionMark,
      color: 'text-foreground icon:text-live',
    },
    paused: { label: '一時停止', icon: CirclePause, color: 'text-muted-foreground' },
    completed: { label: '完了', icon: CircleCheck, color: 'text-muted-foreground' },
    failed: { label: '失敗', icon: CircleAlert, color: 'text-destructive' },
    cancelled: { label: '中止', icon: CircleSlash, color: 'text-muted-foreground' },
  } satisfies Record<WorkStatus, { label: string; icon: typeof Clock; color: string }>
  export { workStatus }

  const allowedTools = [
    ['current_time', '現在時刻'],
    ['create_artifact', '成果物の作成'],
    ['read_artifact', '成果物の参照'],
    ['list_artifacts', '成果物の一覧'],
    ['web_search', 'Web 検索'],
    ['web_fetch', 'Web ページの取得'],
    ['skill_read', 'スキルの参照'],
    ['list_skills', 'スキルの一覧'],
    ['memory_search', 'メモリの検索'],
    ['send_outbox', '確認の依頼'],
  ] as const
  export function toolLabel(tool: string): string {
    return allowedTools.find(([name]) => name === tool)?.[1] ?? '操作'
  }
</script>

<script lang="ts">
  import { goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import ArrowLeft from '@lucide/svelte/icons/arrow-left'
  import ChevronDown from '@lucide/svelte/icons/chevron-down'
  import ChevronLeft from '@lucide/svelte/icons/chevron-left'
  import ChevronRight from '@lucide/svelte/icons/chevron-right'
  import MessageSquare from '@lucide/svelte/icons/message-square'
  import {
    initialWorkAssignee,
    isWorkAssigneeAvailable,
    workAssigneeOnSourceChange,
  } from '#entities/workspace/index.js'
  import { formatFailureReason, reasonOf } from '#shared/api/failure.js'
  import { useMount, watch } from '#shared/lib/effects/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import { Input } from '#shared/ui/input/index.js'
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
  } from '#widgets/app-shell/@x/workspace-work-panel.js'
  import { handlePlainLinkClick } from '../../../shared/lib/link-click.js'
  import WorkFileLinks from './WorkFileLinks.svelte'
  import type { createWorkspaceRoomState } from '#entities/workspace/index.js'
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
    startRequest?: string | undefined
    files?: readonly WorkspaceFileView[]
    startFiles?: string[]
    onselectfile?: (file: WorkspaceFileView) => void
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
  const selectedId = $derived(page.url.searchParams.get('work') ?? undefined)
  const detailQuery = $derived(
    selectedId === undefined ? undefined : workProgress({ workspaceId, workId: selectedId }),
  )
  const detail = $derived(detailQuery?.current)
  const needsAction = $derived(
    works.filter(
      (work) =>
        work.status === 'waiting_input' ||
        work.status === 'waiting_approval' ||
        work.status === 'failed',
    ),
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
    room.messages.filter((message) => message.actor.kind === 'operator'),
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
  let startTools = $state<string[]>([])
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
  function scheduleDate(value: number | undefined): string {
    return value === undefined
      ? '—'
      : new Date(value).toLocaleString('ja-JP', {
          month: 'numeric',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
  }
  const startMemberValid = $derived(isWorkAssigneeAvailable(startMemberId, activeMembers))
  const startValid = $derived(startTitle !== '' && startMemberValid)
  const position = $derived(works.findIndex((work) => work.workId === selectedId))
  const previousWork = $derived(works[position - 1])
  const nextWork = $derived(position < 0 ? undefined : works[position + 1])
  const summary = $derived(
    detail?.history.findLast((entry) => entry.role === 'assistant')?.text ?? detail?.context,
  )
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
  function selectSource(id: string): void {
    startMemberId = workAssigneeOnSourceChange({
      manual: startAssigneeManual,
      current: startMemberId,
      source: operatorMessages.find((message) => message.messageId === id),
      activeMembers,
    })
    startSourceId = id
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
  function openStartRequest(messageId: string): void {
    if (startOpen && submitting) return
    session += 1
    const message = operatorMessages.find((item) => item.messageId === messageId)
    startSourceId = message?.messageId ?? ''
    startMemberId = initialWorkAssignee(message, activeMembers)
    startAssigneeManual = false
    startTools = []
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
    (messageId) => {
      if (messageId === undefined) return
      queueMicrotask(() => openStartRequest(messageId))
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
        ? resolve('/(app)/workspaces/[workspaceId]', { workspaceId })
        : resolve(`/(app)/workspaces/[workspaceId]?work=${encodeURIComponent(workId)}`, {
            workspaceId,
          }),
      { reset: false },
    )
  }
  function openMessage(messageId: string): void {
    ondetailback?.()
    void goto(
      resolve(`/(app)/workspaces/[workspaceId]?message=${encodeURIComponent(messageId)}`, {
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
      await action(requestId(key))
      actionRequests.delete(key)
    } catch (failure) {
      if (key.startsWith('start:') && (!startOpen || activeSession !== session)) {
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
    return Array.from(message.content.replace(/\s+/g, ' ').trim()).slice(0, 60).join('')
  }
  async function submitStart(): Promise<void> {
    const source = operatorMessages.find((message) => message.messageId === startSourceId)
    if (source === undefined || !startValid || filesLoading || limitInvalid) return
    const submitted = session
    const toolsKey = startFilterTools ? [...startTools].sort().join(',') : 'default'
    if (startFiles.length > 50) {
      error = '添付できるファイルは50件までです。選択済みのファイルを外してください。'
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

{#snippet workStatus(status: WorkStatus, label?: string)}
  {const current = $derived(statuses[status])}
  <span
    class={cn(
      'inline-flex shrink-0 items-center gap-1 font-normal whitespace-nowrap',
      current.color,
    )}
  >
    <current.icon class="size-3.5" aria-hidden="true" />
    {label ?? current.label}
  </span>
{/snippet}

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
          {@render workStatus(work.status)}
          <span class="truncate">
            {agents.find((agent) => agent.agentId === work.assigneeAgentId)?.displayName ??
              '担当者'}
          </span>
        </span>
        {#if work.reportState === 'rejected'}
          <span class="block text-xs text-destructive">報告を投稿できませんでした</span>
        {/if}
      </span>
      <ChevronRight class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
  </li>
{/snippet}

{#if page.url.searchParams.get('file')}
  {@render requestDialog()}
{:else if layout}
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
        <p class="text-sm text-muted-foreground">作業を読み込んでいます…</p>
      {:else}
        <section class="flex min-w-0 flex-col gap-3 px-1 wrap-anywhere">
          <div class="flex flex-col gap-2">
            <h2 class="text-lg/6 font-semibold tracking-tight">{detail.title}</h2>
            {#if summary}<p class="line-clamp-4 text-sm/6 whitespace-pre-wrap">{summary}</p>{/if}
            <p class="flex flex-wrap items-baseline gap-x-2 text-xs/5 text-muted-foreground">
              {@render workStatus(detail.status)}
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
          <details open class="group min-w-0 px-1 text-sm">
            <summary
              class="flex cursor-pointer list-none items-center gap-2 font-semibold [&::-webkit-details-marker]:hidden"
            >
              <ChevronDown
                class="size-4 -rotate-90 group-open:rotate-0"
                aria-hidden="true"
              />作業の流れ
            </summary>
            <ol class="mt-4 flex flex-col gap-4">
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
                    {#if
                      step.text !== detail.title && (step.text !== summary || step.text.length > 60)
                    }
                      <p class="mt-1 text-sm/6 whitespace-pre-wrap text-muted-foreground">
                        {step.text}
                      </p>
                    {/if}
                  </div>
                </li>
              {/each}
              <li class="flex items-center gap-3 text-sm">
                {@render workStatus(
                  detail.status,
                  detail.status === 'waiting_input'
                    ? '会話で回答待ち'
                    : detail.status === 'waiting_approval'
                      ? '会話で承認待ち'
                      : undefined,
                )}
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
          class="rounded-full px-3 text-xs"
          disabled={room.workspace?.status !== 'active'}
          onclick={() => {
            startFiles = []
            openStartRequest(operatorMessages.at(-1)?.messageId ?? '')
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
      {#if schedules.length > 0}
        <section class="flex flex-col gap-2">
          <h3 class="text-xs text-muted-foreground">定期実行</h3>
          {#each schedules as schedule (schedule.scheduleId)}
            <article
              class="flex min-w-0 flex-col gap-1.5 rounded-lg border p-2.5 text-xs wrap-anywhere"
            >
              <div class="flex items-start justify-between gap-2">
                <p class="min-w-0 font-semibold wrap-break-word">{schedule.title}</p>
                <span
                  class={cn(
                    'shrink-0',
                    schedule.state === 'suspended' ? 'text-running' : 'text-muted-foreground',
                  )}
                >
                  {scheduleStates[schedule.state]}
                </span>
              </div>
              <p class="text-muted-foreground">
                担当:
                {room.workspace?.members.find(
                  (member) => member.agentId === schedule.assigneeAgentId,
                )?.displayName ?? 'メンバー'}
                ・{scheduleFrequency(schedule.everySeconds)}
              </p>
              <p class="text-muted-foreground">
                次回: {scheduleDate(schedule.nextDue)}・{schedule.executions}/{
                  schedule.maxExecutions
                }
                回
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
                    {@render workStatus(schedule.latestWorkStatus)}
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
                      void run(
                        `schedule:${schedule.scheduleId}:${schedule.updatedAt}:pause`,
                        (requestId) =>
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
                      void run(
                        `schedule:${schedule.scheduleId}:${schedule.updatedAt}:resume`,
                        (requestId) =>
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
                {#if schedule.state !== 'cancelled' && schedule.state !== 'exhausted'}
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={busy}
                    onclick={() =>
                      void run(
                        `schedule:${schedule.scheduleId}:${schedule.updatedAt}:cancel`,
                        (requestId) =>
                          controlWorkSchedule({
                            workspaceId,
                            scheduleId: schedule.scheduleId,
                            requestId,
                            action: 'cancel',
                          }),
                      )
                    }
                  >
                    中止
                  </Button>
                {/if}
              </div>
            </article>
          {/each}
        </section>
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
      {#if finished.length > 0}
        <section class="flex flex-col gap-2">
          <h3 class="text-xs text-muted-foreground">終了</h3>
          <ul class="flex flex-col gap-2">
            {#each finished as work (work.workId)}{@render workRow(work)}{/each}
          </ul>
        </section>
      {/if}
    {/if}
  </div>

  {@render requestDialog()}
{/snippet}

{#snippet requestDialog()}
  <Dialog.Root bind:open={() => startOpen, setStartOpen}>
    <Dialog.Content closedby={submitting ? 'none' : 'any'} showCloseButton={!submitting}>
      <Dialog.Header><Dialog.Title>作業を依頼</Dialog.Title></Dialog.Header>
      {#if !confirmStart}
        <div class="-mx-1 flex min-h-0 flex-col gap-3 overflow-y-auto p-1">
          <label class="flex flex-col gap-1 text-xs">
            元の発言<select
              class="h-9 rounded-md border bg-background px-2"
              value={startSourceId}
              onchange={(event) => selectSource(event.currentTarget.value)}
            >
              {#if !sourceMessage && startSourceId !== ''}
                <option value={startSourceId} disabled>元の発言を選び直してください</option>
              {/if}
              {#each operatorMessages as message (message.messageId)}
                <option value={message.messageId}>{message.content.slice(0, 80)}</option>
              {/each}
            </select>
          </label>
          <label class="flex flex-col gap-1 text-xs">
            担当メンバー<select
              class="h-9 rounded-md border bg-background px-2"
              value={startMemberValid ? startMemberId : ''}
              onchange={(event) => {
                startMemberId = event.currentTarget.value
                startAssigneeManual = true
              }}
            >
              <option value="" disabled>担当を選択してください</option>
              {#each activeMembers as member (member.agentId)}
                <option value={member.agentId}>{member.displayName}</option>
              {/each}
            </select>
          </label>
          <label class="flex items-center gap-2 text-xs">
            <input type="checkbox" bind:checked={startFilterTools} />
            許可する操作を絞る（未チェックは既定の範囲）
          </label>
          {#if startFilterTools}
            <fieldset>
              <legend class="text-xs">許可する操作（すべて外すと操作なし）</legend>
              {#each allowedTools as [tool, label] (tool)}
                <label class="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={startTools.includes(tool)}
                    onchange={() => toggleTool(tool)}
                  />{label}
                </label>
              {/each}
            </fieldset>
          {/if}
          <label class="flex items-center gap-2 text-xs">
            <input type="checkbox" bind:checked={startRecurring} />
            繰り返し依頼する
          </label>
          {#if startRecurring}
            <div class="grid grid-cols-2 gap-2 text-xs">
              <label class="flex flex-col gap-1">
                頻度<select
                  class="h-9 rounded-md border bg-background px-2"
                  bind:value={startEveryMinutes}
                >
                  <option value={60}>1時間ごと</option>
                  <option value={360}>6時間ごと</option>
                  <option value={1440}>毎日</option>
                  <option value={10080}>毎週</option>
                </select>
              </label>
              <label class="flex flex-col gap-1">
                初回<select
                  class="h-9 rounded-md border bg-background px-2"
                  bind:value={startFirstOffsetMinutes}
                >
                  <option value={1}>1分後</option>
                  <option value={60}>1時間後</option>
                  <option value={1440}>明日</option>
                  <option value={10080}>1週間後</option>
                </select>
              </label>
              <label class="flex flex-col gap-1">
                実行上限<Input
                  type="number"
                  min={1}
                  max={100}
                  required
                  bind:value={startMaxExecutions}
                  aria-invalid={limitInvalid}
                  aria-describedby={limitInvalid ? 'work-execution-limit' : undefined}
                />
              </label>
            </div>
            {#if limitInvalid}
              <p id="work-execution-limit" class="text-xs text-destructive" role="alert">
                実行上限は1〜100の整数で入力してください。
              </p>
            {/if}
          {/if}
          <div class="flex flex-col gap-1">
            <span class="text-xs text-muted-foreground">
              既存のファイルを添付（任意・最大50件・選択中 {startFiles.length}/50）
            </span>
            {#if startFiles.length >= 50}
              <span class="text-xs text-muted-foreground" role="status">
                上限に達しました。追加するには選択済みのファイルを外してください。
              </span>
            {/if}
            {#each availableFiles.filter(fileUsable) as file (file.fileId)}
              <label class="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={startFiles.includes(file.fileId)}
                  disabled={!startFiles.includes(file.fileId) && startFiles.length >= 50}
                  onchange={() =>
                    (startFiles = startFiles.includes(file.fileId)
                      ? startFiles.filter((id) => id !== file.fileId)
                      : [...startFiles, file.fileId])
                  }
                />
                <span class="truncate">{file.filename}</span>
              </label>
            {/each}
            {#each unnamedFiles as { fileId, query } (fileId)}
              <label class="flex items-center gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked
                  onchange={() => (startFiles = startFiles.filter((value) => value !== fileId))}
                />{query.error === undefined
                  ? 'ファイル名を確認しています'
                  : 'ファイル名を取得できませんでした'}（外す）
              </label>
            {/each}
            {#if unnamedFiles.some(({ query }) => query.error !== undefined)}
              <Button size="sm" variant="ghost" onclick={refreshUnlistedFiles}>
                ファイル名を再取得
              </Button>
            {/if}
            {#each startFiles.filter(fileUnavailable) as id, index (id)}
              <label class="flex items-center gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked
                  onchange={() => (startFiles = startFiles.filter((value) => value !== id))}
                />利用できないファイル {index + 1}（削除または期限切れ・外す）
              </label>
            {/each}
            {#if availableFiles.length === 0 && unnamedFiles.length === 0}
              <span class="text-xs text-muted-foreground">添付できるファイルはありません</span>
            {/if}
            {#if startFiles.length > 0 && startFilterTools && !startTools.includes('read_artifact')}
              <span class="text-xs text-destructive" role="status">
                「成果物の参照」を許可しないと、担当メンバーは添付ファイルを読めません。
              </span>
            {/if}
          </div>
          {#if error}<p class="text-xs text-destructive" role="alert">{error}</p>{/if}
          {#if startSourceId === ''}
            <p class="text-xs text-muted-foreground" role="status">
              元の発言がありません。先に会話で依頼内容を送信してください。
            </p>
          {:else if !sourceMessage}
            <p class="text-xs text-destructive" role="alert">
              元の発言が候補から外れました。別の発言を選んでください。
            </p>
          {:else if startMemberId !== '' && !startMemberValid}
            <p class="text-xs text-destructive" role="alert">
              担当メンバーが参加していないため選び直してください。
            </p>
          {/if}
          <Button
            disabled={!startValid || limitInvalid || startFiles.length > 50 || filesLoading}
            onclick={() => {
              if (startRecurring && startScheduledAt === undefined) {
                startScheduledAt = Date.now() + startFirstOffsetMinutes * 60_000
              }
              if (!startRecurring) startScheduledAt = undefined
              error = undefined
              confirmStart = true
            }}
          >
            確認へ
          </Button>
        </div>
      {:else if !startValid}
        <p class="text-sm text-destructive" role="alert">
          元の発言または担当メンバーが利用できなくなったため、確認をやり直してください。
        </p>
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
          <p class="whitespace-pre-wrap">
            元の依頼:
            {sourceMessage?.content}
          </p>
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
                : startTools.map(toolLabel).join('、')
              : '既定の範囲'}
          </p>
          {#if startRecurring}
            <p>
              繰り返し:
              {startEveryMinutes === 60
                ? '1時間ごと'
                : startEveryMinutes === 360
                  ? '6時間ごと'
                  : startEveryMinutes === 1440
                    ? '毎日'
                    : '毎週'}
              （初回
              {startFirstOffsetMinutes === 1
                ? '1分後'
                : startFirstOffsetMinutes === 60
                  ? '1時間後'
                  : startFirstOffsetMinutes === 1440
                    ? '明日'
                    : '1週間後'}
              {startScheduledAt === undefined
                ? ''
                : `（${new Date(startScheduledAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}）`}
              、上限 {startMaxExecutions} 回）
            </p>
            <p class="text-xs text-muted-foreground">
              初回実行までに期限切れになるファイルは添付できません。
            </p>
          {/if}
          {#if error}<p class="text-xs text-destructive" role="alert">{error}</p>{/if}
          <div class="flex flex-wrap gap-2">
            <Button
              disabled={busy || !startValid || filesLoading}
              onclick={() => void submitStart()}
            >
              {startRecurring ? '定期依頼を送る' : '依頼する'}
            </Button><Button
              variant="ghost"
              disabled={busy}
              onclick={() => {
                startScheduledAt = undefined
                confirmStart = false
              }}
            >
              戻る
            </Button>
          </div>
        </div>
      {/if}
    </Dialog.Content>
  </Dialog.Root>
{/snippet}
