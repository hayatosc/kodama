<script lang="ts">
  import { goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import ArrowLeft from '@lucide/svelte/icons/arrow-left'
  import { SvelteMap } from 'svelte/reactivity'
  import { formatFailureReason, reasonOf } from '#shared/api/failure.js'
  import { watch } from '#shared/lib/effects/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import * as Dialog from '#shared/ui/dialog/index.js'
  import { Input } from '#shared/ui/input/index.js'
  import { Textarea } from '#shared/ui/textarea/index.js'
  import {
    answerWork,
    controlWorkSchedule,
    createWorkSchedule,
    followUpWork,
    pauseWork,
    resolveWorkApproval,
    resumeWork,
    retryWork,
    startWork,
    stopWork,
    workProgress,
    workSchedules,
    workspaceFile,
  } from '../api/workspace.remote.js'
  import { handlePlainLinkClick } from '../model/link-click.js'
  import {
    initialWorkAssignee,
    isWorkAssigneeAvailable,
    workAssigneeOnSourceChange,
  } from '../model/work-assignee.js'
  import WorkFileLinks from './WorkFileLinks.svelte'
  import type { createWorkspaceRoomState } from '../model/room-state.svelte.js'
  import type {
    AgentSummary,
    WorkspaceFileView,
    WorkspaceMessageView,
    WorkspaceWorkSummary,
    WorkScheduleView,
    WorkStatus,
  } from '@kodama/agents/protocol'

  let {
    workspaceId,
    room,
    agents,
    works,
    selectedFile,
    onworksrefresh,
    ondetailback,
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
    ondetailback?: () => void
    startRequest?: string | undefined
    files?: readonly WorkspaceFileView[]
    startFiles?: string[]
    onselectfile?: (file: WorkspaceFileView) => void
  } = $props()
  const fieldId = $props.id()
  const followHintId = `${fieldId}-follow-hint`
  const titleHintId = `${fieldId}-title-hint`
  const contextHintId = `${fieldId}-context-hint`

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
  const filesLoading = $derived(
    unlistedFiles.some(({ query }) => query.error === undefined && query.current === undefined),
  )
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
  const statusLabels: Record<WorkStatus, string> = {
    queued: '待機中',
    running: '進行中',
    waiting_input: '質問あり',
    waiting_approval: '承認待ち',
    paused: '一時停止',
    completed: '完了',
    failed: '失敗',
    cancelled: '中止',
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
  let busy = $state(false)
  const START_TITLE_MAX = 200
  const TEXT_MAX = 4000
  let error = $state<string | undefined>()
  let followDrafts = $state<Record<string, string>>({})
  const followText = $derived(detail === undefined ? '' : (followDrafts[detail.workId] ?? ''))
  const followValid = $derived(followText.trim() !== '' && followText.trim().length <= TEXT_MAX)
  const followTooLong = $derived(followText.trim().length > TEXT_MAX)
  let approvalNotes = $state<Record<string, string>>({})
  let selections = $state<Record<string, number[]>>({})
  const actionRequests = new SvelteMap<string, string>()
  let startOpen = $state(false)
  let startSourceId = $state('')
  let startMemberId = $state('')
  let startAssigneeManual = $state(false)
  let startTitle = $state('')
  let startContext = $state('')
  let startTools = $state<string[]>([])
  let startFilterTools = $state(false)
  let startRecurring = $state(false)
  let startEveryMinutes = $state(1440)
  let startFirstOffsetMinutes = $state(60)
  let startMaxExecutions = $state(100)
  let startScheduledAt = $state<number | undefined>()
  let confirmStart = $state(false)
  const startSourceValid = $derived(
    operatorMessages.some((message) => message.messageId === startSourceId),
  )
  const startMemberValid = $derived(isWorkAssigneeAvailable(startMemberId, activeMembers))
  const startValid = $derived(
    startSourceValid &&
      startMemberValid &&
      startTitle.trim() !== '' &&
      startTitle.trim().length <= START_TITLE_MAX &&
      startContext.trim().length <= TEXT_MAX,
  )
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
  const titleTooLong = $derived(startTitle.trim().length > START_TITLE_MAX)
  const contextTooLong = $derived(startContext.trim().length > TEXT_MAX)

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
  function toolLabel(tool: string): string {
    return allowedTools.find(([name]) => name === tool)?.[1] ?? '操作'
  }
  function approvalReason(reason: string): string {
    return /^Tool .+ requires operator approval before execution$/.test(reason)
      ? '実行前に確認が必要です'
      : reason
  }
  function selectSource(id: string): void {
    const previous = operatorMessages.find((message) => message.messageId === startSourceId)
    const next = operatorMessages.find((message) => message.messageId === id)
    if (startTitle.trim() === '' || startTitle === defaultTitle(previous)) {
      startTitle = defaultTitle(next)
    }
    startMemberId = workAssigneeOnSourceChange({
      manual: startAssigneeManual,
      current: startMemberId,
      source: next,
      activeMembers,
    })
    startSourceId = id
  }
  function closeDetail(): void {
    const target = detail?.sourceMessageId ?? detail?.reportMessageId
    if (target !== undefined) openMessage(target)
    else openWork(undefined)
    ondetailback?.()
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
    const message = operatorMessages.find((item) => item.messageId === messageId)
    startSourceId = message?.messageId ?? ''
    startMemberId = initialWorkAssignee(message, activeMembers)
    startAssigneeManual = false
    startTitle =
      message === undefined
        ? availableFiles.find((file) => file.fileId === startFiles[0])?.filename !== undefined
          ? `${availableFiles.find((file) => file.fileId === startFiles[0])?.filename ?? 'ファイル'} について確認`
          : ''
        : defaultTitle(message)
    startContext = ''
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
  watch(
    () => startOpen,
    (open) => {
      if (open) return
      queueMicrotask(() => {
        confirmStart = false
        startAssigneeManual = false
        startFiles = []
        startScheduledAt = undefined
        error = undefined
      })
    },
  )
  function requestId(key = 'default'): string {
    const existing = actionRequests.get(key)
    if (existing !== undefined) return existing
    const next = crypto.randomUUID()
    actionRequests.set(key, next)
    return next
  }
  function openWork(workId: string | undefined): void {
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
    void goto(
      resolve(`/(workspace)/workspaces/[workspaceId]?message=${encodeURIComponent(messageId)}`, {
        workspaceId,
      }),
      { reset: false },
    )
  }
  async function run(key: string, action: (id: string) => Promise<unknown>): Promise<boolean> {
    if (busy) return false
    busy = true
    error = undefined
    try {
      await action(requestId(key))
      actionRequests.delete(key)
    } catch (failure) {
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
          error =
            '選択したファイルは削除または期限切れのため利用できません。ファイルを選び直してください'
          confirmStart = false
          startScheduledAt = undefined
        } else {
          error = '依頼に使用したファイルが削除または期限切れのため、再試行できません'
        }
      } else {
        error = formatFailureReason(failure)
      }
      busy = false
      return false
    }
    await Promise.allSettled([
      Promise.resolve().then(() => onworksrefresh()),
      schedulesQuery.refresh(),
      ...(detailQuery === undefined ? [] : [detailQuery.refresh()]),
    ])
    busy = false
    return true
  }
  function defaultTitle(message: WorkspaceMessageView | undefined): string {
    if (message === undefined) return ''
    return message.content.replace(/\s+/g, ' ').trim().slice(0, 60)
  }
  async function submitStart(): Promise<void> {
    const source = operatorMessages.find((message) => message.messageId === startSourceId)
    if (
      source === undefined ||
      !isWorkAssigneeAvailable(startMemberId, activeMembers) ||
      !startValid
    ) {
      confirmStart = false
      error = '元の発言または担当メンバーが利用できなくなったため、確認をやり直してください'
      return
    }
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
    const everySeconds = startEveryMinutes * 60
    if (startRecurring && startScheduledAt === undefined) {
      error = '初回の予定時刻を確認してください'
      confirmStart = false
      return
    }
    const startAt = startRecurring
      ? (startScheduledAt ?? 0)
      : Date.now() + startFirstOffsetMinutes * 60_000
    const scheduleKey = startRecurring
      ? `:${everySeconds}:${startFirstOffsetMinutes}:${startMaxExecutions}:${startAt}`
      : ''
    const key = `start:${workspaceId}:${source.messageId}:${startMemberId}:${startTitle.trim()}:${startContext.trim()}:${toolsKey}:${inputIds.join(',')}${scheduleKey}`
    await run(key, async (id) => {
      if (startRecurring) {
        await createWorkSchedule({
          requestId: id,
          workspaceId,
          sourceMessageId: source.messageId,
          assigneeAgentId: startMemberId,
          title: startTitle.trim(),
          ...(startContext.trim().length > 0 ? { context: startContext.trim() } : {}),
          ...(startFilterTools ? { allowedTools: startTools } : {}),
          ...(inputIds.length > 0 ? { inputIds } : {}),
          everySeconds,
          startAt,
          maxExecutions: startMaxExecutions,
        })
        confirmStart = false
        startOpen = false
        startFiles = []
        startRequest = undefined
        await schedulesQuery.refresh().catch(() => undefined)
        return
      }
      const created = await startWork({
        requestId: id,
        workspaceId,
        sourceMessageId: source.messageId,
        assigneeAgentId: startMemberId,
        title: startTitle.trim(),
        ...(startContext.trim().length > 0 ? { context: startContext.trim() } : {}),
        ...(startFilterTools ? { allowedTools: startTools } : {}),
        ...(inputIds.length > 0 ? { inputIds } : {}),
      })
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
  function toggleChoice(approvalId: string, index: number, max: number): void {
    const current = selections[approvalId] ?? []
    if (current.includes(index)) {
      selections = { ...selections, [approvalId]: current.filter((item) => item !== index) }
      return
    }
    if (max === 1) {
      selections = { ...selections, [approvalId]: [index] }
      return
    }
    if (current.length < max) {
      selections = { ...selections, [approvalId]: [...current, index] }
    }
  }
</script>

{#snippet workRow(work: WorkspaceWorkSummary)}
  <li class="flex items-start gap-2 rounded-lg border bg-card p-2 text-xs">
    <div class="min-w-0 flex-1">
      <button
        type="button"
        class="block w-full truncate text-start font-semibold hover:underline"
        onclick={() => openWork(work.workId)}
      >
        {work.title}
      </button>
      <span class="text-muted-foreground">{statusLabels[work.status]}</span>
      {#if work.reportState === 'rejected'}
        <span class="block text-destructive">報告を投稿できませんでした</span>
      {/if}
      <div class="mt-1 flex flex-wrap gap-2 text-muted-foreground">
        {#if work.sourceMessageId}
          <a
            class="underline"
            href={resolve(
              `/(workspace)/workspaces/[workspaceId]?message=${encodeURIComponent(work.sourceMessageId ?? '')}`,
              { workspaceId },
            )}
            onclick={(event) =>
              handlePlainLinkClick(event, () => openMessage(work.sourceMessageId ?? ''))
            }
          >
            元の依頼
          </a>
        {/if}
        {#if work.reportMessageId}
          <a
            class="underline"
            href={resolve(
              `/(workspace)/workspaces/[workspaceId]?message=${encodeURIComponent(work.reportMessageId ?? '')}`,
              { workspaceId },
            )}
            onclick={(event) =>
              handlePlainLinkClick(event, () => openMessage(work.reportMessageId ?? ''))
            }
          >
            完了報告
          </a>
        {/if}
      </div>
    </div>
  </li>
{/snippet}

<div class="flex shrink-0 flex-col gap-4">
  {#if selectedId !== undefined}
    <div class="flex items-center justify-between gap-2">
      <Button variant="ghost" size="sm" class="rounded-full" onclick={closeDetail}>
        <ArrowLeft class="size-3.5" aria-hidden="true" /> 会話へ戻る
      </Button>
    </div>
    {#if detail === undefined && detailQuery?.error}
      <p class="text-sm text-destructive" role="alert">
        この作業は表示できません。会話へ戻って状態を確認してください。
      </p>
    {:else if detail === undefined}
      <p class="text-sm text-muted-foreground">作業を読み込んでいます…</p>
    {:else}
      <section class="flex flex-col gap-2">
        <div class="flex items-start justify-between gap-2">
          <div>
            <h2 class="text-base font-semibold">{detail.title}</h2>
            <p class="text-xs text-muted-foreground">
              {statusLabels[detail.status]} ·
              {agents.find((agent) => agent.agentId === detail.assigneeAgentId)?.displayName ??
                '担当者'}
            </p>
          </div>
        </div>
        {#if detail.context}
          <p class="text-sm wrap-break-word whitespace-pre-wrap text-muted-foreground">
            {detail.context}
          </p>
        {/if}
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
              variant="secondary"
              disabled={busy}
              onclick={() =>
                void run(`resume:${workspaceId}:${detail.workId}`, (requestId) =>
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
              variant="secondary"
              disabled={busy}
              onclick={() =>
                void run(`retry:${workspaceId}:${detail.workId}`, (requestId) =>
                  retryWork({ workspaceId, workId: detail.workId, requestId }),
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
              variant="ghost"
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

      {#if detail.status === 'waiting_approval' || detail.status === 'waiting_input'}
        {#each detail.pending as call (call.approvalId)}
          <section class="flex flex-col gap-2 rounded-xl border bg-card p-3 text-sm">
            <h3 class="font-semibold">{call.kind === 'question' ? '質問' : '承認の確認'}</h3>
            {#if call.question}<p class="whitespace-pre-wrap">{call.question}</p>{/if}
            {#if call.kind === 'approval' && call.toolName}
              <p class="text-xs text-muted-foreground">許可する操作: {toolLabel(call.toolName)}</p>
            {/if}
            {#if call.target && call.target !== call.toolName}
              <p class="text-xs text-muted-foreground">
                対象: {call.target.replace(/^filename:\s*/, '')}
              </p>
            {/if}
            {#if call.reason}
              <p class="text-xs text-muted-foreground">理由: {approvalReason(call.reason)}</p>
            {/if}
            {#if call.expiresAt}
              <p class="text-xs text-muted-foreground">
                期限: {new Date(call.expiresAt).toLocaleString('ja-JP')}
              </p>
            {/if}
            {#if call.kind === 'question' && call.choices !== undefined}
              <fieldset class="flex flex-col gap-1">
                <legend class="text-xs text-muted-foreground">
                  {(call.minSelections ?? 1) === (call.maxSelections ?? 1)
                    ? `${call.minSelections ?? 1}件選択`
                    : `${call.minSelections ?? 1}〜${call.maxSelections ?? call.choices.length}件選択`}
                </legend>
                {#each call.choices as choice, index (choice.index ?? index)}
                  {const value = choice.index ?? index}
                  <label class="flex items-start gap-2 rounded-lg border p-2 text-xs">
                    <input
                      type={call.maxSelections === 1 ? 'radio' : 'checkbox'}
                      name={`question-${call.approvalId}`}
                      checked={(selections[call.approvalId] ?? []).includes(value)}
                      onchange={() =>
                        toggleChoice(
                          call.approvalId,
                          value,
                          call.maxSelections ?? call.choices?.length ?? 1,
                        )
                      }
                    />
                    <span>
                      <span class="font-semibold">{choice.label}</span><span
                        class="block text-muted-foreground"
                      >
                        {choice.detail}
                      </span>
                    </span>
                  </label>
                {/each}
              </fieldset>
              <Button
                size="sm"
                disabled={
                  busy || (selections[call.approvalId]?.length ?? 0) < (call.minSelections ?? 1)
                }
                onclick={() =>
                  void run(
                    `answer:${workspaceId}:${detail.workId}:${call.approvalId}:${(selections[call.approvalId] ?? []).join(',')}`,
                    (requestId) =>
                      answerWork({
                        workspaceId,
                        workId: detail.workId,
                        requestId,
                        approvalId: call.approvalId,
                        selected: selections[call.approvalId] ?? [],
                      }),
                  )
                }
              >
                回答する
              </Button>
            {:else}
              <Input
                bind:value={
                  () => approvalNotes[call.approvalId] ?? '',
                  (value) => {
                    approvalNotes = { ...approvalNotes, [call.approvalId]: value }
                  }
                }
                placeholder="補足（任意）"
                aria-label="承認の補足"
              />
              <div class="flex gap-2">
                <Button
                  size="sm"
                  disabled={busy}
                  onclick={() =>
                    void run(
                      `approve:${workspaceId}:${detail.workId}:${call.approvalId}:${(approvalNotes[call.approvalId] ?? '').trim()}`,
                      (requestId) =>
                        resolveWorkApproval({
                          workspaceId,
                          workId: detail.workId,
                          requestId,
                          approvalId: call.approvalId,
                          decision: 'approve',
                          ...((approvalNotes[call.approvalId] ?? '').trim()
                            ? { note: (approvalNotes[call.approvalId] ?? '').trim() }
                            : {}),
                        }),
                    )
                  }
                >
                  承認する
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onclick={() =>
                    void run(
                      `deny:${workspaceId}:${detail.workId}:${call.approvalId}:${(approvalNotes[call.approvalId] ?? '').trim()}`,
                      (requestId) =>
                        resolveWorkApproval({
                          workspaceId,
                          workId: detail.workId,
                          requestId,
                          approvalId: call.approvalId,
                          decision: 'deny',
                          ...((approvalNotes[call.approvalId] ?? '').trim()
                            ? { note: (approvalNotes[call.approvalId] ?? '').trim() }
                            : {}),
                        }),
                    )
                  }
                >
                  拒否する
                </Button>
              </div>
            {/if}
          </section>
        {/each}
      {/if}

      {#if detail.status === 'running' || detail.status === 'waiting_input'}
        <section class="flex flex-col gap-2">
          <Textarea
            value={followText}
            oninput={(event) => {
              if (detail !== undefined) {
                followDrafts = { ...followDrafts, [detail.workId]: event.currentTarget.value }
              }
            }}
            rows={2}
            aria-label="追加の指示"
            placeholder="追加の指示や方針変更"
            aria-invalid={followTooLong}
            aria-describedby={followHintId}
          />
          <p
            id={followHintId}
            class={followTooLong ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}
            role={followTooLong ? 'alert' : undefined}
          >
            {followTooLong ? '追加の指示は4000文字以内で入力してください' : '4000文字まで'}
          </p>
          <div class="flex gap-2">
            <Button
              size="sm"
              disabled={busy || !followValid}
              onclick={() => {
                const workId = detail.workId
                const original = followDrafts[workId] ?? ''
                const content = original.trim()
                void run(`followup:${workspaceId}:${workId}:${content}`, async (requestId) => {
                  await followUpWork({
                    workspaceId,
                    workId,
                    requestId,
                    content,
                    mode: 'followUp',
                  })
                  if ((followDrafts[workId] ?? '') === original) {
                    const next = { ...followDrafts }
                    delete next[workId]
                    followDrafts = next
                  }
                })
              }}
            >
              追加で指示
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || !followValid}
              onclick={() => {
                const workId = detail.workId
                const original = followDrafts[workId] ?? ''
                const content = original.trim()
                void run(`steer:${workspaceId}:${workId}:${content}`, async (requestId) => {
                  await followUpWork({
                    workspaceId,
                    workId,
                    requestId,
                    content,
                    mode: 'steer',
                  })
                  if ((followDrafts[workId] ?? '') === original) {
                    const next = { ...followDrafts }
                    delete next[workId]
                    followDrafts = next
                  }
                })
              }}
            >
              方針を変更
            </Button>
          </div>
        </section>
      {/if}

      <WorkFileLinks
        {workspaceId}
        workId={detail.workId}
        epoch={room.workFileEpoch(detail.workId)}
        heading="この作業のファイル"
        onselect={(file) => onselectfile?.(file)}
      />
      <section class="flex flex-col gap-2">
        <h3 class="text-xs text-muted-foreground">履歴</h3>
        {#if detail.history.length === 0}
          <p class="text-sm text-muted-foreground">まだ履歴はありません。</p>
        {/if}
        {#each detail.history as item, index (index)}
          <p
            class={`rounded-lg bg-muted/40 p-2 text-sm whitespace-pre-wrap${item.role === 'user' ? ' text-end' : ''}`}
          >
            <span class="block text-xs text-muted-foreground">
              {item.role === 'user' ? '依頼者' : '担当者'}
            </span>
            {item.text}
          </p>
        {/each}
      </section>
      <div class="flex flex-wrap gap-3 pb-2 text-xs">
        {#if detail.sourceMessageId}
          <a
            class="underline"
            href={resolve(
              `/(workspace)/workspaces/[workspaceId]?message=${encodeURIComponent(detail.sourceMessageId ?? '')}`,
              { workspaceId },
            )}
            onclick={(event) =>
              handlePlainLinkClick(event, () => openMessage(detail.sourceMessageId ?? ''))
            }
          >
            元の投稿
          </a>
        {/if}
        {#if detail.reportMessageId}
          <a
            class="underline"
            href={resolve(
              `/(workspace)/workspaces/[workspaceId]?message=${encodeURIComponent(detail.reportMessageId ?? '')}`,
              { workspaceId },
            )}
            onclick={(event) =>
              handlePlainLinkClick(event, () => openMessage(detail.reportMessageId ?? ''))
            }
          >
            完了報告
          </a>
        {/if}
      </div>
    {/if}
  {:else}
    <section class="flex items-center justify-between gap-2">
      <h2 class="text-xs font-normal text-muted-foreground">作業</h2>
      <Button
        size="sm"
        variant="ghost"
        class="h-7 rounded-full px-2 text-xs"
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
    {#if schedulesQuery.error && schedulesQuery.current === undefined}
      <p class="text-xs text-destructive" role="alert">
        定期実行を読み込めませんでした。時間をおいて再読み込みしてください。
      </p>
    {/if}
    {#if schedules.length > 0}
      <section class="flex flex-col gap-2">
        <h3 class="text-xs text-muted-foreground">定期実行</h3>
        {#each schedules as schedule (schedule.scheduleId)}
          <article class="flex flex-col gap-1.5 rounded-lg border p-2.5 text-xs">
            <div class="flex items-start justify-between gap-2">
              <p class="min-w-0 font-semibold wrap-break-word">{schedule.title}</p>
              <span class="shrink-0 text-muted-foreground">{scheduleStates[schedule.state]}</span>
            </div>
            <p class="text-muted-foreground">
              担当:
              {room.workspace?.members.find((member) => member.agentId === schedule.assigneeAgentId)
                ?.displayName ?? 'メンバー'}
              ・{scheduleFrequency(schedule.everySeconds)}
            </p>
            <p class="text-muted-foreground">
              次回: {scheduleDate(schedule.nextDue)}・{schedule.executions}/{schedule.maxExecutions}
              回
            </p>
            {#if schedule.latestWorkId}
              <a
                class="self-start underline"
                href={resolve(
                  `/(workspace)/workspaces/[workspaceId]?work=${encodeURIComponent(schedule.latestWorkId)}`,
                  { workspaceId },
                )}
                onclick={(event) =>
                  handlePlainLinkClick(event, () => openWork(schedule.latestWorkId ?? ''))
                }
              >
                最新の結果:
                {schedule.latestWorkStatus === undefined
                  ? '確認中'
                  : statusLabels[schedule.latestWorkStatus]}
              </a>
            {/if}
            <div class="flex flex-wrap gap-2">
              {#if schedule.state === 'active'}
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onclick={() =>
                    void run(`schedule:${schedule.scheduleId}:pause`, (requestId) =>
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
                    void run(`schedule:${schedule.scheduleId}:resume`, (requestId) =>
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
                  variant="ghost"
                  disabled={busy}
                  onclick={() =>
                    void run(`schedule:${schedule.scheduleId}:cancel`, (requestId) =>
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
    {#if works.length === 0 && schedules.length === 0 && !schedulesQuery.error}
      <p class="text-sm text-muted-foreground">
        まだ作業はありません。本人の発言から作業を依頼できます。
      </p>
    {:else if works.length === 0 && schedules.length > 0}
      <p class="text-sm text-muted-foreground">まだ実行された作業はありません。</p>
    {/if}
    {#if needsAction.length > 0}
      <section class="flex flex-col gap-2">
        <h3 class="text-xs text-muted-foreground">対応が必要</h3>
        <ul class="flex flex-col gap-2">
          {#each needsAction as work (work.workId)}{@render workRow(work)}{/each}
        </ul>
      </section>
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

<Dialog.Root bind:open={startOpen}>
  <Dialog.Content>
    <Dialog.Header><Dialog.Title>作業を依頼</Dialog.Title></Dialog.Header>
    {#if !confirmStart}
      <div class="flex max-h-[70vh] flex-col gap-3 overflow-y-auto">
        <label class="flex flex-col gap-1 text-xs">
          元の発言<select
            class="h-9 rounded-md border bg-background px-2"
            value={startSourceId}
            onchange={(event) => selectSource(event.currentTarget.value)}
          >
            {#if !startSourceValid && startSourceId !== ''}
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
          {#if startMemberId !== '' && !startMemberValid}
            <span class="text-xs text-destructive" role="alert">
              担当メンバーが参加していないため選び直してください。
            </span>
          {/if}
        </label>
        <label class="flex flex-col gap-1 text-xs">
          タイトル<Input
            bind:value={startTitle}
            aria-label="作業タイトル"
            aria-invalid={titleTooLong}
            aria-describedby={titleHintId}
          />
          <span
            id={titleHintId}
            class={titleTooLong ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}
            role={titleTooLong ? 'alert' : undefined}
          >
            {titleTooLong ? 'タイトルは200文字以内で入力してください' : '200文字まで'}
          </span>
        </label>
        <label class="flex flex-col gap-1 text-xs">
          文脈（任意）<Textarea
            bind:value={startContext}
            rows={3}
            aria-label="作業の文脈"
            aria-invalid={contextTooLong}
            aria-describedby={contextHintId}
          />
          <span
            id={contextHintId}
            class={contextTooLong ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}
            role={contextTooLong ? 'alert' : undefined}
          >
            {contextTooLong ? '文脈は4000文字以内で入力してください' : '4000文字まで'}
          </span>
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
                value={startMaxExecutions}
                onchange={(event) =>
                  (startMaxExecutions = Math.min(
                    100,
                    Math.max(1, Math.trunc(Number(event.currentTarget.value))),
                  ))
                }
              />
            </label>
          </div>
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
        {#if startSourceId === '' || operatorMessages.length === 0}
          <p class="text-xs text-muted-foreground" role="status">
            元の発言がありません。先に会話で依頼内容を送信してください。
          </p>
        {:else if !startSourceValid}
          <p class="text-xs text-muted-foreground" role="status">
            元の発言が候補から外れました。別の発言を選んで確認してください。
          </p>
        {/if}
        <Button
          disabled={!startValid || startFiles.length > 50 || filesLoading}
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
      <div class="flex flex-col gap-3 text-sm">
        <p class="text-destructive" role="alert">
          元の発言または担当メンバーが利用できなくなったため、確認をやり直してください。
        </p>
        <div>
          <Button
            variant="ghost"
            onclick={() => {
              startScheduledAt = undefined
              confirmStart = false
            }}
          >
            戻る
          </Button>
        </div>
      </div>
    {:else}
      <div class="flex flex-col gap-3 text-sm">
        <p class="font-semibold">次の内容で依頼しますか？</p>
        <p>
          担当:
          {room.workspace?.members.find((member) => member.agentId === startMemberId)?.displayName}
        </p>
        <p>タイトル: {startTitle}</p>
        <p class="whitespace-pre-wrap">
          元の依頼:
          {operatorMessages.find((message) => message.messageId === startSourceId)?.content}
        </p>
        <p>文脈: {startContext || 'なし'}</p>
        <p>
          添付ファイル:
          {startFiles.length === 0
            ? 'なし'
            : startFiles
                .map(
                  (id) => availableFiles.find((file) => file.fileId === id)?.filename ?? 'ファイル',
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
        <div class="flex gap-2">
          <Button disabled={busy || !startValid || filesLoading} onclick={() => void submitStart()}>
            {startRecurring ? '定期依頼を送る' : '依頼する'}
          </Button><Button
            variant="ghost"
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
