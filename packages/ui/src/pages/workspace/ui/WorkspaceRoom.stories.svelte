<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { error } from '@sveltejs/kit'
  import { expect, mocked, userEvent, waitFor, within } from 'storybook/test'
  import { sendWorkspaceMessage, updateWorkspace } from '../api/workspace.remote.js'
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

  function refusal(message: string): unknown {
    try {
      error(400, message)
    } catch (failure) {
      return failure
    }
  }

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
  const lostRecipientRoom = roomFor('active')
  const uncertainRoom = roomFor('active')
  const editRoom = roomFor('active')
  const archivedRoom = roomFor('archived')
</script>

<Story name="Default" asChild>
  <div class="h-dvh">
    <WorkspaceRoom {workspaceId} room={activeRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="Archived"
  asChild
  play={async ({ canvas }) => {
    await canvas.findByText('アーカイブ済みのため新しいメッセージは送れません。')
    await expect(canvas.queryByRole('button', { name: 'Workspace を編集' })).toBeNull()
  }}
>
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

<Story
  name="Lost recipient"
  asChild
  parameters={{
    docs: {
      description: {
        story: 'The chosen member became unavailable, so sending asks for a recipient again.',
      },
    },
  }}
  play={async ({ canvas }) => {
    mocked(sendWorkspaceMessage).mockClear()
    await userEvent.click(await canvas.findByRole('button', { name: /^reviewer$/ }))
    lostRecipientRoom.setAgentRegistry([researchId])
    await userEvent.type(canvas.getByRole('textbox', { name: 'メッセージ' }), '確認{Enter}')
    await expect(await canvas.findByText('誰に返信しますか？')).toBeVisible()
    await expect(sendWorkspaceMessage).not.toHaveBeenCalled()
  }}
>
  <div class="h-dvh">
    <WorkspaceRoom {workspaceId} room={lostRecipientRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="Send retry"
  asChild
  parameters={{
    docs: {
      description: {
        story:
          'A lost response repeats the same request; a refused one starts a new request next time.',
      },
    },
  }}
  play={async ({ canvas }) => {
    const send = mocked(sendWorkspaceMessage)
    send.mockClear()
    send.mockRejectedValueOnce(new Error('Failed to fetch'))
    send.mockRejectedValueOnce(refusal('agent_unavailable: paused'))
    await userEvent.click(await canvas.findByRole('button', { name: /^reviewer$/ }))
    const composer = canvas.getByRole('textbox', { name: 'メッセージ' })
    await userEvent.type(composer, '確認{Enter}')
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    uncertainRoom.setAgentRegistry([researchId])
    await expect(uncertainRoom.mentions(workspaceId)).toEqual([])
    await userEvent.type(composer, '{Enter}')
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    await expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
    await waitFor(() => expect(uncertainRoom.pendingSend(workspaceId)).toBeUndefined())
    await userEvent.type(composer, '{Enter}')
    await expect(await canvas.findByText('誰に返信しますか？')).toBeVisible()
  }}
>
  <div class="h-dvh">
    <WorkspaceRoom {workspaceId} room={uncertainRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="Edit one field"
  asChild
  parameters={{ viewport: { value: 'desktop' } }}
  play={async ({ canvas }) => {
    const update = mocked(updateWorkspace)
    update.mockClear()
    await userEvent.click(await canvas.findByRole('button', { name: 'メンバーと詳細' }))
    const body = within(document.body)
    const [edit] = await body.findAllByRole('button', { name: 'Workspace を編集' })
    if (edit === undefined) throw new Error('Missing edit button')
    await userEvent.click(edit)
    const dialog = within(await body.findByRole('dialog', { name: 'Workspace を編集' }))
    const name = dialog.getByLabelText('名前')
    await userEvent.clear(name)
    await userEvent.type(name, '新しい名前')
    await userEvent.click(dialog.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    await expect(update.mock.calls[0]?.[0]).toMatchObject({ name: '新しい名前' })
    await expect(update.mock.calls[0]?.[0]).not.toHaveProperty('instructions')
  }}
>
  <div class="h-dvh">
    <WorkspaceRoom {workspaceId} room={editRoom} agents={storyAgents} />
  </div>
</Story>
