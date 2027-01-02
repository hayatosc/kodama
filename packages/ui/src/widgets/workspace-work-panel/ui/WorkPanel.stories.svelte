<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, within } from 'storybook/test'
  import { SvelteMap } from 'svelte/reactivity'
  import { createWorkspaceRoomState } from '#entities/workspace/index.js'
  import { workSchedules, workspaceRoomRemote } from '#testing/workspace-remote.js'
  import WorkPanel from './WorkPanel.svelte'
  import type { WorkspaceWorkSummary, WorkStatus } from '@kodama/agents/protocol'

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
  const room = createWorkspaceRoomState(workspaceRoomRemote)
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
  workSchedules.mockReturnValue({
    get current() {
      return mode === 'Empty' || mode === 'One' ? [] : [schedule]
    },
    refresh: fn(async () => undefined),
    error: undefined,
  })
</script>

<Story
  name="定期実行の一覧と操作"
  asChild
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
    />
  </div>
</Story>

<Story
  name="Work states"
  asChild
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
