<script lang="ts">
  import { goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import ChevronRight from '@lucide/svelte/icons/chevron-right'
  import { formatFailureReason, reasonOf } from '#shared/api/failure.js'
  import { watch } from '#shared/lib/effects/index.js'
  import { Button } from '#shared/ui/button/index.js'
  import {
    controlWorkSchedule,
    workProgress,
    workSchedules,
  } from '#widgets/app-shell/@x/workspace-work-panel.js'
  import WorkDetail from './WorkDetail.svelte'
  import WorkScheduleList from './WorkScheduleList.svelte'
  import WorkStartDialog from './WorkStartDialog.svelte'
  import WorkStatus from './WorkStatus.svelte'
  import type { createWorkspaceRoomState } from '#entities/workspace/index.js'
  import type {
    AgentSummary,
    WorkspaceFileView,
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
  let error = $state<string | undefined>()
  const schedulesQuery = $derived(workSchedules({ workspaceId }))
  const schedules = $derived(schedulesQuery.current ?? [])
  const position = $derived(works.findIndex((work) => work.workId === selectedId))
  const previousWork = $derived(works[position - 1])
  const nextWork = $derived(position < 0 ? undefined : works[position + 1])
  const summary = $derived(
    detail?.history.findLast((entry) => entry.role === 'assistant')?.text ?? detail?.context,
  )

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

  function requestId(key = 'default'): string {
    const existing = actionRequests.get(key)
    if (existing !== undefined) return existing
    const next = crypto.randomUUID()
    actionRequests.set(key, next)
    return next
  }

  function openWork(workId: string | undefined): void {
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

  async function run(
    key: string,
    action: (id: string) => Promise<unknown>,
    onfailure?: (failure: unknown) => void,
  ): Promise<boolean> {
    if (busy) return false
    pendingAction = key
    error = undefined
    try {
      await action(requestId(key))
      actionRequests.delete(key)
    } catch (failure) {
      if (key.startsWith('resume:') || key.startsWith('retry:'))
        await detailQuery?.refresh().catch(() => undefined)
      if (onfailure) {
        onfailure(failure)
      } else {
        const reason = reasonOf(failure)
        error =
          reason.includes('workspace_file_unavailable') ||
          reason.includes('work_inputs_unavailable')
            ? '依頼に使用したファイルが削除または期限切れのため、再試行できません'
            : formatFailureReason(failure)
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
          <WorkStatus status={work.status} />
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

{#snippet content()}
  <div class="flex min-w-0 shrink-0 flex-col gap-4 px-1">
    {#if selectedId !== undefined}
      <WorkDetail
        {workspaceId}
        {detail}
        loadError={detailQuery?.error !== undefined}
        {summary}
        {agents}
        total={works.length}
        {position}
        {previousWork}
        {nextWork}
        {busy}
        {error}
        {operatorMessages}
        fileEpoch={detail === undefined ? '0:0' : room.workFileEpoch(detail.workId)}
        onopenwork={openWork}
        onclose={closeDetail}
        onopenmessage={openMessage}
        {onselectfile}
        {run}
      />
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
            startRequest = operatorMessages.at(-1)?.messageId ?? ''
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
        <WorkScheduleList
          {workspaceId}
          {schedules}
          members={room.workspace?.members}
          {busy}
          oncontrol={(schedule, action) =>
            void run(
              `schedule:${schedule.scheduleId}:${schedule.updatedAt}:${action}`,
              (requestId) =>
                controlWorkSchedule({
                  workspaceId,
                  scheduleId: schedule.scheduleId,
                  requestId,
                  action,
                }),
            )
          }
          {openWork}
        />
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
{/snippet}

<WorkStartDialog
  {workspaceId}
  {operatorMessages}
  {activeMembers}
  {files}
  {selectedFile}
  filesEpoch={room.filesEpoch}
  {busy}
  bind:startRequest
  bind:startFiles
  {run}
  {onscheduled}
  clearSelection={() => {
    if (page.url.searchParams.get('file') || selectedId !== undefined) openWork(undefined)
  }}
  {openWork}
>
  {#snippet children(dialog: Snippet, open: boolean)}
    {#snippet panel()}
      {@render content()}
      {@render dialog()}
    {/snippet}
    {#if page.url.searchParams.get('file')}
      {@render dialog()}
    {:else if layout}
      {@render layout(panel, open)}
    {:else}
      {@render panel()}
    {/if}
  {/snippet}
</WorkStartDialog>
