<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, within } from 'storybook/test'
  import { SvelteMap } from 'svelte/reactivity'
  import { workSchedules } from '#testing/workspace-remote.js'
  import { createWorkspaceRoomState } from '../model/room-state.svelte.js'
  import WorkPanel from './WorkPanel.svelte'

  const { Story } = defineMeta({
    title: 'Kodama/WorkPanel',
    component: WorkPanel,
    tags: ['autodocs'],
  })
</script>

<script lang="ts">
  const workspaceId = '019abf00-0000-7000-8000-000000000010'
  const researchId = '019abf00-0000-7000-8000-000000000011'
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
    current: [schedule],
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
  <div class="w-80 border p-4">
    <WorkPanel
      {workspaceId}
      {room}
      {agents}
      works={[]}
      listReady
      actionRequests={new SvelteMap<string, string>()}
      oncancelrequest={fn()}
      onworksrefresh={() => undefined}
    />
  </div>
</Story>
