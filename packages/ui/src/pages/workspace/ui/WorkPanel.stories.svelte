<script module lang="ts">
  import { page } from '$app/state'
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, screen, userEvent, waitFor, within } from 'storybook/test'
  import { SvelteMap } from 'svelte/reactivity'
  import { loadStreamdown } from '#entities/message/index.js'
  import {
    controlWorkSchedule,
    startWork,
    workProgress,
    workProgressView,
    workSchedules,
  } from '#testing/workspace-remote.js'
  import { createWorkspaceRoomState } from '../model/room-state.svelte.js'
  import WorkPanel from './WorkPanel.svelte'
  import type { WorkScheduleView, WorkspaceWorkSummary, WorkStatus } from '@kodama/agents/protocol'

  const Streamdown = await loadStreamdown()

  const { Story } = defineMeta({
    title: 'Kodama/WorkPanel',
    component: WorkPanel,
    tags: ['autodocs'],
    parameters: { layout: 'padded' },
  })
</script>

<script lang="ts">
  const workspaceId = '019abf00-0000-7000-8000-000000000010'
  const researchId = '019abf00-0000-7000-8000-000000000011'
  const modes = ['Demo data', 'Worst case', 'Empty', 'One', '1,000 rows'] as const
  let mode = $state<(typeof modes)[number]>('Demo data')
  const worst = $derived(mode === 'Worst case' || mode === '1,000 rows')
  const samples = [
    [
      'waiting_approval',
      '比較レポートの保存',
      `https://example.org/research/${'cross-lingual-retrieval-evaluation-'.repeat(5)}`.slice(
        0,
        200,
      ),
    ],
    ['waiting_input', '検索精度の評価方法を確認', '⚗️ 査読結果と補足資料の比較・مراجعة النتائج'],
    ['failed', '引用元の再取得'],
    ['running', '先行研究を要約', 'A'],
    ['queued', '査読コメントを整理'],
    ['paused', '参考資料の翻訳'],
    ['completed', '根拠の照合'],
    ['cancelled', '重複の確認'],
  ] as const satisfies readonly [WorkStatus, string, string?][]
  const counts = {
    'Demo data': samples.length,
    'Worst case': samples.length,
    Empty: 0,
    One: 1,
    '1,000 rows': 1000,
  }
  const works = $derived(
    Array.from({ length: counts[mode] }, (_, index): WorkspaceWorkSummary => {
      const [status, title, stressTitle] = samples[index % samples.length] ?? samples[0]
      return {
        workId: `work-${index}`,
        workspaceId,
        assigneeAgentId: worst && status === 'failed' ? 'former' : researchId,
        status,
        title: worst ? (stressTitle ?? title) : title,
        revision: 1,
        updatedAt: 1,
      }
    }),
  )
  const room = createWorkspaceRoomState()
  room.select(workspaceId)
  room.applyEvent({
    type: 'snapshot',
    workspaceId,
    workspace: {
      workspaceId,
      name: '研究メンバー',
      status: 'active',
      members: [
        {
          agentId: researchId,
          displayName: 'research',
          status: 'active',
          participation: 'normal',
        },
      ],
      revision: 1,
      lastMessageSeq: 0,
      unreadCount: 0,
      working: false,
      createdAt: 1,
      updatedAt: 1,
      instructions: '',
    },
    messages: [],
    turns: [],
    routingMessageIds: [],
    readPosition: 0,
  })
  const longName = 'グローバルサプライチェーン最適化・需要予測アシスタント（関東第二営業部）'
  const longAsk =
    '来週の経営会議で使う資料として、四半期の売上・粗利・解約率を地域別に集計し、前年同期との差が大きい項目を三つ選んで理由を添えてください。\n数字の出典は必ず明記し、推測の部分は推測と分かるように書いてください。'
  const requestRoom = createWorkspaceRoomState()
  requestRoom.select(workspaceId)
  requestRoom.applyEvent({
    type: 'snapshot',
    workspaceId,
    workspace: {
      workspaceId,
      name: '研究メンバー',
      status: 'active',
      members: [
        { agentId: researchId, displayName: longName, status: 'active', participation: 'normal' },
      ],
      revision: 1,
      lastMessageSeq: 1,
      unreadCount: 0,
      working: false,
      createdAt: 1,
      updatedAt: 1,
      instructions: '',
    },
    messages: [
      {
        messageId: 'ask-1',
        requestId: 'request-ask-1',
        mentions: [],
        seq: 1,
        actor: { kind: 'operator' },
        content: longAsk,
        everyone: false,
        createdAt: 1,
      },
    ],
    turns: [],
    routingMessageIds: [],
    readPosition: 1,
  })
  const sharedFile = {
    fileId: 'file-story-1',
    workspaceId,
    sourceKind: 'operator' as const,
    filename: '2026年度第3四半期_地域別売上・粗利・解約率の集計_最終版_v12（経営会議用）.xlsx',
    mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    size: 48_000,
    state: 'ready' as const,
    createdAt: 1,
    expiresAt: Date.now() + 86_400_000,
  }
  const agents = [
    {
      agentId: researchId,
      kind: 'working' as const,
      displayName: 'research',
      status: 'active' as const,
      desiredVersion: 1,
      appliedVersion: 1,
      pending: false,
      createdAt: 1,
      updatedAt: 1,
    },
  ]
  const schedule = {
    scheduleId: 'schedule-story-1',
    workspaceId,
    sourceMessageId: 'm1',
    assigneeAgentId: researchId,
    title: '毎日の確認作業',
    context: '',
    inputIds: [],
    everySeconds: 86400,
    startAt: 1,
    maxExecutions: 100,
    executions: 2,
    state: 'active' as const,
    nextDue: Date.now() + 3_600_000,
    latestWorkId: 'work-story-1',
    latestWorkStatus: 'completed' as const,
    createdAt: 1,
    updatedAt: 1,
  }
  const manySchedules: WorkScheduleView[] = [
    { ...schedule, scheduleId: 'schedule-open', title: longAsk },
    {
      ...schedule,
      scheduleId: 'schedule-ended',
      title: '先月の週次確認',
      state: 'exhausted',
      nextDue: undefined,
      executions: 100,
      updatedAt: 1,
    },
  ]
  const work = (index: number, status: WorkspaceWorkSummary['status'], title: string) => ({
    workId: `work-${index}`,
    workspaceId,
    assigneeAgentId: researchId,
    title,
    status,
    revision: 1,
    updatedAt: Date.UTC(2026, 11, 28) - index * 3_600_000,
    link: '/',
  })
  const manyWorks: WorkspaceWorkSummary[] = [
    ...Array.from({ length: 12 }, (_, index) =>
      work(index + 1, index % 4 === 3 ? 'cancelled' : 'completed', `終わった集計 ${index + 1}`),
    ),
    work(20, 'waiting_approval', longAsk),
    work(21, 'failed', '為替レートの更新'),
    work(22, 'running', '競合製品の比較'),
  ]
</script>

{#snippet prose(content: string)}
  <Streamdown {content} />
{/snippet}

<Story
  name="定期実行の一覧と操作"
  asChild
  beforeEach={() => {
    workSchedules.mockReturnValue({
      current: [schedule],
      refresh: fn(async () => undefined),
      error: undefined,
    })
    return () => workSchedules.mockReset()
  }}
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByText('毎日の確認作業')).toBeVisible()
    await expect(canvas.getByText(/定期実行中/)).toBeVisible()
    await expect(canvas.getByRole('link', { name: /最新の結果: 完了/ })).toBeVisible()
    await expect(canvas.getByRole('button', { name: '一時停止' })).toBeVisible()
    await expect(canvas.getByRole('button', { name: '中止' })).toBeVisible()
  }}
>
  <div class="w-80 max-w-full border p-4">
    <WorkPanel
      {workspaceId}
      {room}
      {agents}
      works={[]}
      listReady
      actionRequests={new SvelteMap<string, string>()}
      onworksrefresh={() => undefined}
      {prose}
    />
  </div>
</Story>

<Story
  name="作業の依頼は一度で送れる"
  asChild
  beforeEach={() => {
    startWork.mockClear()
  }}
  play={async () => {
    const dialog = within(await screen.findByRole('dialog', { name: '作業を依頼' }))
    await expect(dialog.getByText(/推測の部分は推測と分かるように/)).toBeVisible()
    await userEvent.click(dialog.getByRole('checkbox', { name: '使える操作を絞る' }))
    const read = dialog.getByRole('checkbox', { name: 'ファイルの読み込み' })
    await expect(read).toBeChecked()
    await userEvent.click(read)
    await expect(dialog.getByText(/担当メンバーは添付ファイルを読めません/)).toBeVisible()
    await userEvent.click(read)
    await userEvent.click(dialog.getByRole('button', { name: '依頼する' }))
    await waitFor(() => expect(startWork).toHaveBeenCalledTimes(1))
    await expect(startWork).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceMessageId: 'ask-1',
        assigneeAgentId: researchId,
        inputIds: ['file-story-1'],
        allowedTools: expect.arrayContaining(['read_artifact', 'web_search']),
      }),
    )
  }}
>
  <WorkPanel
    {workspaceId}
    room={requestRoom}
    agents={agents.map((agent) => ({ ...agent, displayName: longName }))}
    works={[]}
    listReady
    files={[sharedFile]}
    startFiles={['file-story-1']}
    startRequest={{ messageId: 'ask-1' }}
    actionRequests={new SvelteMap<string, string>()}
    onworksrefresh={() => undefined}
    {prose}
  />
</Story>

<Story
  name="報告は表や太字のまま一度だけ読める"
  asChild
  beforeEach={() => {
    const previous = new URL(page.url.href)
    page.url = new URL('?work=work-1', previous)
    workProgress.mockReturnValue({
      current: {
        ...workProgressView,
        status: 'completed',
        history: [
          { role: 'user', text: '部署ごとの人数と会費の合計を出して' },
          { role: 'assistant', text: 'まず表を**確認**しています。' },
          {
            role: 'assistant',
            text: '**合計**は次のとおりです。\n\n| 部署 | 会費 |\n|---|---:|\n| 営業 | 13,000円 |\n| 開発 | 16,000円 |\n\n- 未入金は2人\n- 締め切りは金曜日',
          },
        ],
      },
      error: undefined,
      refresh: fn(async () => undefined),
    })
    return () => {
      page.url = previous
      workProgress.mockReset()
    }
  }}
  play={async ({ canvas }) => {
    await expect(await canvas.findAllByRole('table')).toHaveLength(1)
    const cell = getComputedStyle(canvas.getByRole('cell', { name: '営業' }))
    await expect(cell.borderBlockEndWidth).toBe('1px')
    const amounts = getComputedStyle(canvas.getByRole('columnheader', { name: '会費' }))
    await expect(amounts.textAlign).toMatch(/right|end/)
    await expect(canvas.getByText('合計')).toBeVisible()
    await expect(canvas.queryByText(/\*\*/)).toBeNull()
  }}
>
  <div class="w-80 border p-4">
    <WorkPanel
      {workspaceId}
      {room}
      {agents}
      works={[]}
      listReady
      actionRequests={new SvelteMap<string, string>()}
      onworksrefresh={() => undefined}
      {prose}
    />
  </div>
</Story>

<Story
  name="作業が多いときは対応が必要なものから並ぶ"
  asChild
  beforeEach={() => {
    controlWorkSchedule.mockClear()
    workSchedules.mockReturnValue({
      current: manySchedules,
      refresh: fn(async () => undefined),
      error: undefined,
    })
    return () => workSchedules.mockReset()
  }}
  play={async ({ canvas }) => {
    const headings = await canvas.findAllByRole('heading', { level: 3 })
    await expect(headings.map((heading) => heading.textContent)).toEqual([
      '対応が必要',
      '進行中',
      '定期実行',
      '終了',
    ])
    await expect(canvas.queryByText('終わった集計 12')).toBeNull()
    await userEvent.click(canvas.getByRole('button', { name: 'ほか8件の終了した作業を表示' }))
    await expect(canvas.getByText('終わった集計 12')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '終了した作業を折りたたむ' }))
    await userEvent.click(canvas.getByRole('button', { name: '中止' }))
    const dialog = within(await screen.findByRole('alertdialog'))
    await expect(controlWorkSchedule).not.toHaveBeenCalled()
    await userEvent.click(dialog.getByRole('button', { name: '定期依頼を中止' }))
    await waitFor(() =>
      expect(controlWorkSchedule).toHaveBeenCalledWith(
        expect.objectContaining({ scheduleId: 'schedule-open', action: 'cancel' }),
      ),
    )
  }}
>
  <div class="h-dvh overflow-y-auto p-4">
    <WorkPanel
      {workspaceId}
      room={requestRoom}
      agents={agents.map((agent) => ({ ...agent, displayName: longName }))}
      works={manyWorks}
      listReady
      actionRequests={new SvelteMap<string, string>()}
      onworksrefresh={() => undefined}
      {prose}
    />
  </div>
</Story>

<Story
  name="Work states"
  asChild
  beforeEach={() => {
    workSchedules.mockReturnValue({
      get current() {
        return mode === 'Empty' || mode === 'One' ? [] : [schedule]
      },
      refresh: fn(async () => undefined),
      error: undefined,
    })
    return () => workSchedules.mockReset()
  }}
  play={async ({ canvasElement, userEvent }) => {
    const canvas = within(canvasElement)
    const approval = canvas.getByText('承認待ち')
    await expect(approval.getBoundingClientRect().top).toBeLessThan(
      canvas.getByText('定期実行').getBoundingClientRect().top,
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Worst case' }))
    const list = canvas.getByRole('button', { name: /cross-lingual/ })
    await expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth)
    await expect(canvas.getByText('承認待ち')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Demo data' }))
  }}
>
  <div class="mx-auto w-full max-w-md pb-24">
    <WorkPanel
      {workspaceId}
      {room}
      agents={
        worst
          ? agents.map((agent) => ({
              ...agent,
              displayName: 'bartholomew.fitzgerald@northwind-industries-holdings.example.com',
            }))
          : agents
      }
      {works}
      listReady
      actionRequests={new SvelteMap<string, string>()}
      onworksrefresh={() => undefined}
      {prose}
    />
    <div
      class="fixed inset-x-0 bottom-2 mx-auto flex w-fit max-w-full flex-wrap justify-center rounded-lg bg-muted p-1 text-xs"
    >
      {#each modes as option (option)}
        <button
          type="button"
          class="rounded-md px-2 py-1 aria-pressed:bg-background"
          aria-pressed={option === mode}
          onclick={() => (mode = option)}
        >
          {option}
        </button>
      {/each}
    </div>
  </div>
</Story>
