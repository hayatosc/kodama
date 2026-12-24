<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, userEvent } from 'storybook/test'
  import { createWorkspaceRoomState } from '../model/room-state.svelte.js'
  import WorkspaceRoom from './WorkspaceRoom.svelte'

  const { Story } = defineMeta({
    title: 'Kodama/WorkspaceRoom',
    component: WorkspaceRoom,
    tags: ['autodocs'],
    parameters: { layout: 'fullscreen' },
  })
</script>

<script lang="ts">
  const workspaceId = '019abf00-0000-7000-8000-000000000010'
  const researchId = '019abf00-0000-7000-8000-000000000011'
  const reviewerId = '019abf00-0000-7000-8000-000000000012'
  const storyAgents = [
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
    {
      agentId: reviewerId,
      kind: 'working' as const,
      displayName: 'reviewer',
      status: 'active' as const,
      desiredVersion: 1,
      appliedVersion: 1,
      pending: false,
      createdAt: 1,
      updatedAt: 1,
    },
  ]

  function roomFor(status: 'active' | 'archived') {
    const room = createWorkspaceRoomState()
    room.select(workspaceId)
    room.applyEvent({
      type: 'snapshot',
      workspaceId,
      workspace: {
        workspaceId,
        name: '研究メンバー',
        status,
        members: [
          {
            agentId: researchId,
            displayName: 'research',
            status: 'active',
            participation: 'normal',
          },
          {
            agentId: reviewerId,
            displayName: 'reviewer',
            status: 'active',
            participation: 'normal',
          },
        ],
        revision: 3,
        lastMessageSeq: 2,
        unreadCount: 0,
        working: false,
        createdAt: 1,
        updatedAt: 2,
        instructions: '根拠を添えて簡潔に返す。',
      },
      messages: [
        {
          seq: 1,
          messageId: 'm1',
          requestId: 'r1',
          actor: { kind: 'operator' },
          content: 'この計画の弱点を挙げてください。',
          mentions: [researchId],
          createdAt: 1,
        },
        {
          seq: 2,
          messageId: 'm2',
          requestId: 'r2',
          actor: { kind: 'agent', agentId: researchId, displayName: 'research' },
          content: '計測の前提が未定義です。まず評価指標を決める必要があります。',
          mentions: [],
          replyToMessageId: 'm1',
          createdAt: 2,
        },
      ],
      turns: [
        {
          turnId: 't1',
          messageId: 'm1',
          agentId: researchId,
          state: 'completed',
          attempt: 1,
          createdAt: 1,
          resultMessageId: 'm2',
        },
      ],
      readPosition: 2,
    })
    return room
  }

  const activeRoom = roomFor('active')
  const archivedRoom = roomFor('archived')
</script>

<Story name="Default" asChild>
  <div class="h-dvh">
    <WorkspaceRoom {workspaceId} room={activeRoom} agents={storyAgents} />
  </div>
</Story>

<Story name="Archived" asChild>
  <div class="h-dvh">
    <WorkspaceRoom {workspaceId} room={archivedRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="Single recipient selection"
  asChild
  play={async ({ canvas }) => {
    const research = await canvas.findByRole('button', { name: /^research$/ })
    const reviewer = canvas.getByRole('button', { name: /^reviewer$/ })
    await userEvent.click(research)
    await expect(research).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(reviewer)
    await expect(research).toHaveAttribute('aria-pressed', 'false')
    await expect(reviewer).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(reviewer)
    await expect(reviewer).toHaveAttribute('aria-pressed', 'false')
  }}
>
  <div class="h-dvh">
    <WorkspaceRoom {workspaceId} room={activeRoom} agents={storyAgents} />
  </div>
</Story>
