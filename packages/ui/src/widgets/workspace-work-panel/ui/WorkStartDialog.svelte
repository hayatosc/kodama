<script lang="ts">
  import {
    WORK_INPUT_LIMIT,
    WORK_SCHEDULE_MAX_EXECUTIONS,
    type WorkspaceFileView,
    type WorkspaceMemberView,
    type WorkspaceMessageView,
  } from '@kodama/agents/protocol'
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
    createWorkSchedule,
    startWork,
    workspaceFile,
  } from '#widgets/app-shell/@x/workspace-work-panel.js'
  import { allowedTools, toolLabel } from '../model/work-tools.js'
  import type { Snippet } from 'svelte'

  type WorkActionRunner = (
    key: string,
    action: (id: string) => Promise<unknown>,
    onfailure?: (failure: unknown) => void,
  ) => Promise<boolean>

  let {
    workspaceId,
    operatorMessages,
    activeMembers,
    files = [],
    selectedFile,
    filesEpoch,
    busy,
    startRequest = $bindable(),
    startFiles = $bindable([]),
    children,
    run,
    onscheduled,
    clearSelection,
    openWork,
  }: {
    workspaceId: string
    operatorMessages: readonly WorkspaceMessageView[]
    activeMembers: readonly WorkspaceMemberView[]
    files?: readonly WorkspaceFileView[]
    selectedFile?: WorkspaceFileView | undefined
    filesEpoch: number
    busy: boolean
    startRequest?: string | undefined
    startFiles?: string[]
    children: Snippet<[dialog: Snippet, open: boolean]>
    run: WorkActionRunner
    onscheduled?: () => void
    clearSelection?: () => void
    openWork: (workId: string | undefined) => void
  } = $props()

  const listedFiles = $derived(
    selectedFile === undefined || files.some((file) => file.fileId === selectedFile.fileId)
      ? files
      : [selectedFile, ...files],
  )
  const unlistedFiles = $derived(
    startFiles
      .filter((id) => !listedFiles.some((file) => file.fileId === id))
      .map((fileId) => ({ fileId, query: workspaceFile({ workspaceId, fileId }) })),
  )
  const availableFiles = $derived([
    ...listedFiles,
    ...unlistedFiles.flatMap(({ query }) =>
      query.current !== undefined && !fileGone(query.error) ? [query.current] : [],
    ),
  ])
  const unnamedFiles = $derived(
    unlistedFiles.filter(({ query }) => query.current === undefined && !fileGone(query.error)),
  )
  const filesLoading = $derived(unnamedFiles.length > 0)

  let error = $state<string | undefined>()
  let session = 0
  let startOpen = $state(false)
  let submitting = $state(false)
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
  let startMaxExecutions = $state<number | undefined>(WORK_SCHEDULE_MAX_EXECUTIONS)
  const limitInvalid = $derived(
    startRecurring &&
      (startMaxExecutions === undefined ||
        !Number.isInteger(startMaxExecutions) ||
        startMaxExecutions < 1 ||
        startMaxExecutions > WORK_SCHEDULE_MAX_EXECUTIONS),
  )
  let startScheduledAt = $state<number | undefined>()
  let confirmStart = $state(false)
  const startMemberValid = $derived(isWorkAssigneeAvailable(startMemberId, activeMembers))
  const startValid = $derived(startTitle !== '' && startMemberValid)

  useMount(() => () => {
    session += 1
  })

  watch(() => filesEpoch, refreshUnlistedFiles)

  watch(
    () => startRequest,
    (messageId) => {
      if (messageId === undefined) return
      queueMicrotask(() => openStartRequest(messageId))
    },
  )

  function refreshUnlistedFiles(): void {
    for (const { query } of unlistedFiles) void query.refresh().catch(() => undefined)
  }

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

  function selectSource(id: string): void {
    startMemberId = workAssigneeOnSourceChange({
      manual: startAssigneeManual,
      current: startMemberId,
      source: operatorMessages.find((message) => message.messageId === id),
      activeMembers,
    })
    startSourceId = id
  }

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
    startMaxExecutions = WORK_SCHEDULE_MAX_EXECUTIONS
    startScheduledAt = undefined
    confirmStart = false
    error = undefined
    startOpen = true
    startRequest = undefined
  }

  function setStartOpen(nextOpen: boolean): void {
    if (startOpen && submitting) return
    if (startOpen && !nextOpen) {
      confirmStart = false
      startFiles = []
      startScheduledAt = undefined
      error = undefined
    }
    startOpen = nextOpen
  }

  function defaultTitle(message: WorkspaceMessageView | undefined): string {
    if (message === undefined) return ''
    return Array.from(message.content.replace(/\s+/g, ' ').trim()).slice(0, 60).join('')
  }

  function handleStartFailure(failure: unknown, submitted: number): void {
    if (!startOpen || session !== submitted) return
    const reason = reasonOf(failure)
    const inputUnavailable =
      reason.includes('workspace_file_unavailable') || reason.includes('work_inputs_unavailable')
    if (reason.includes('work_schedule_start_expired')) {
      error = '初回の予定時刻が過ぎました。もう一度確認してください'
      confirmStart = false
      startScheduledAt = undefined
    } else if (inputUnavailable) {
      refreshUnlistedFiles()
      error = startRecurring
        ? 'ファイルが削除されたか、初回実行までに期限が切れます。ファイルを選び直すか、初回を早めてください'
        : 'ファイルが削除されたか、期限が切れました。ファイルを選び直してください'
      confirmStart = false
      startScheduledAt = undefined
    } else {
      error = formatFailureReason(failure)
    }
  }

  async function submitStart(): Promise<void> {
    const source = operatorMessages.find((message) => message.messageId === startSourceId)
    if (source === undefined || !startValid || filesLoading || limitInvalid || submitting) return
    const submitted = session
    const toolsKey = startFilterTools ? [...startTools].sort().join(',') : 'default'
    if (startFiles.length > WORK_INPUT_LIMIT) {
      error = `添付できるファイルは${WORK_INPUT_LIMIT}件までです。選択済みのファイルを外してください。`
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
    error = undefined
    submitting = true
    try {
      await run(
        key,
        async (id) => {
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
            clearSelection?.()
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
        },
        (failure) => handleStartFailure(failure, submitted),
      )
    } finally {
      submitting = false
    }
  }

  function toggleTool(tool: string): void {
    startTools = startTools.includes(tool)
      ? startTools.filter((item) => item !== tool)
      : [...startTools, tool]
  }
</script>

{@render children(dialog, startOpen)}

{#snippet dialog()}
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
                  max={WORK_SCHEDULE_MAX_EXECUTIONS}
                  required
                  bind:value={startMaxExecutions}
                  aria-invalid={limitInvalid}
                  aria-describedby={limitInvalid ? 'work-execution-limit' : undefined}
                />
              </label>
            </div>
            {#if limitInvalid}
              <p id="work-execution-limit" class="text-xs text-destructive" role="alert">
                実行上限は1〜{WORK_SCHEDULE_MAX_EXECUTIONS}の整数で入力してください。
              </p>
            {/if}
          {/if}
          <div class="flex flex-col gap-1">
            <span class="text-xs text-muted-foreground">
              既存のファイルを添付（任意・最大{WORK_INPUT_LIMIT}件・選択中 {startFiles.length}/{
                WORK_INPUT_LIMIT
              }）
            </span>
            {#if startFiles.length >= WORK_INPUT_LIMIT}
              <span class="text-xs text-muted-foreground" role="status">
                上限に達しました。追加するには選択済みのファイルを外してください。
              </span>
            {/if}
            {#each availableFiles.filter(fileUsable) as file (file.fileId)}
              <label class="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={startFiles.includes(file.fileId)}
                  disabled={
                    !startFiles.includes(file.fileId) && startFiles.length >= WORK_INPUT_LIMIT
                  }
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
            disabled={
              !startValid || limitInvalid || startFiles.length > WORK_INPUT_LIMIT || filesLoading
            }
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
            {activeMembers.find((member) => member.agentId === startMemberId)?.displayName}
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
