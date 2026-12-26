<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { error } from '@sveltejs/kit'
  import { expect, userEvent, waitFor, within } from 'storybook/test'
  import { MESSAGE_CONTENT_MAX_LENGTH } from '#shared/config/message-limit.js'
  import {
    changeWorkspaceMembers,
    retryWorkspaceTurn,
    sendWorkspaceMessage,
    updateWorkspace,
  } from '#testing/workspace-remote.js'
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
          { agentId: researchId, displayName: 'research', status: 'active' },
          { agentId: reviewerId, displayName: 'reviewer', status: 'active' },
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
  const pickerRoom = roomFor('active')
  const competingRoom = roomFor('active')
  const replacementRoom = roomFor('active')
  const editRoom = roomFor('active')
  const archivedRoom = roomFor('archived')
  const failedRoom = roomFor('active')
  failedRoom.applyEvent({
    type: 'turn',
    workspaceId,
    turn: {
      turnId: 't2',
      messageId: 'm1',
      agentId: reviewerId,
      state: 'failed',
      attempt: 1,
      createdAt: 1,
      error: 'rate_limited',
    },
  })
  const longDraftRoom = roomFor('active')

  function replacePausedMember(agentId: string) {
    const workspace = replacementRoom.workspace
    if (!workspace) throw new Error('Missing workspace')
    replacementRoom.setWorkspace({
      ...workspace,
      revision: workspace.revision + 1,
      members: [{ agentId, displayName: 'paused', status: 'paused' }],
    })
  }
</script>

<Story name="Default" asChild>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={activeRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="Archived"
  asChild
  play={async ({ canvas }) => {
    await canvas.findByText('アーカイブ済みのため新しいメッセージは送れません。')
    await expect(canvas.queryByRole('button', { name: 'ワークスペースを編集' })).toBeNull()
    const details = canvas.queryByRole('button', { name: 'メンバーと詳細' })
    if (details) await userEvent.click(details)
    await expect(
      await within(document.body).findByRole('link', { name: 'research と直接話す' }),
    ).toHaveAttribute('href', expect.stringContaining('/agents/'))
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={archivedRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="Single recipient selection"
  asChild
  play={async ({ canvas }) => {
    const trigger = await canvas.findByRole('button', { name: '宛先を選択' })
    await expect(canvas.queryByRole('button', { name: 'research' })).toBeNull()
    await userEvent.click(trigger)
    await userEvent.click(await canvas.findByRole('button', { name: 'research' }))
    await expect(trigger).toHaveTextContent('@research')
    await expect(canvas.getByRole('textbox', { name: 'メッセージ' })).toHaveFocus()
    await userEvent.click(trigger)
    await userEvent.click(await canvas.findByRole('button', { name: 'reviewer' }))
    await expect(trigger).toHaveTextContent('@reviewer')
    await userEvent.click(trigger)
    await userEvent.click(await canvas.findByRole('button', { name: 'reviewer', pressed: true }))
    await expect(trigger).toHaveAccessibleName('宛先を選択')
  }}
>
  <div class="flex h-dvh">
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
    sendWorkspaceMessage.mockClear()
    await userEvent.click(await canvas.findByRole('button', { name: '宛先を選択' }))
    await userEvent.click(await canvas.findByRole('button', { name: 'reviewer' }))
    lostRecipientRoom.setAgentRegistry([researchId])
    await userEvent.type(canvas.getByRole('textbox', { name: 'メッセージ' }), '確認{Enter}')
    await expect(await canvas.findByText('誰に送信しますか？')).toBeVisible()
    await expect(sendWorkspaceMessage).not.toHaveBeenCalled()
  }}
>
  <div class="flex h-dvh">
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
    const send = sendWorkspaceMessage
    send.mockClear()
    const firstAttempt = Promise.withResolvers<never>()
    send.mockReturnValueOnce(firstAttempt.promise)
    send.mockRejectedValueOnce(refusal('agent_unavailable: paused'))
    await userEvent.click(await canvas.findByRole('button', { name: '宛先を選択' }))
    await userEvent.click(await canvas.findByRole('button', { name: 'reviewer' }))
    const composer = canvas.getByRole('textbox', { name: 'メッセージ' })
    await userEvent.type(composer, '確認{Enter}')
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    const recipient = canvas.getByRole('button', { name: '宛先を変更: reviewer' })
    await expect(recipient).toBeDisabled()
    firstAttempt.reject(new Error('Failed to fetch'))
    await waitFor(() => expect(recipient).toBeEnabled())
    uncertainRoom.setAgentRegistry([researchId])
    await expect(uncertainRoom.mentions(workspaceId)).toEqual([])
    await userEvent.type(composer, '{Enter}')
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    await expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
    await waitFor(() => expect(uncertainRoom.pendingSend(workspaceId)).toBeUndefined())
    await userEvent.type(composer, '{Enter}')
    await expect(await canvas.findByText('誰に送信しますか？')).toBeVisible()
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={uncertainRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="Retry a prompted send with an explicit recipient"
  asChild
  play={async ({ canvas }) => {
    sendWorkspaceMessage.mockClear().mockRejectedValueOnce(new Error('Failed to fetch'))
    const composer = canvas.getByRole('textbox', { name: 'メッセージ' })
    await userEvent.type(composer, '確認{Enter}')
    await userEvent.click(await canvas.findByRole('button', { name: /reviewer\s*に送信/ }))
    await waitFor(() => expect(sendWorkspaceMessage).toHaveBeenCalledTimes(1))
    await userEvent.click(canvas.getByRole('button', { name: '宛先を選択' }))
    await userEvent.click(await canvas.findByRole('button', { name: 'reviewer' }))
    await userEvent.type(composer, '{Enter}')
    await waitFor(() => expect(sendWorkspaceMessage).toHaveBeenCalledTimes(2))
    await expect(sendWorkspaceMessage.mock.calls[1]).toEqual(sendWorkspaceMessage.mock.calls[0])
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={pickerRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="A newer send owns the pending request"
  asChild
  play={async ({ canvas }) => {
    sendWorkspaceMessage.mockClear()
    await userEvent.click(await canvas.findByRole('button', { name: '宛先を選択' }))
    await userEvent.click(await canvas.findByRole('button', { name: 'research' }))
    await userEvent.type(canvas.getByRole('textbox', { name: 'メッセージ' }), '確認{Enter}')
    await expect(competingRoom.pendingSend(workspaceId)?.requestId).toBe('newer')
    await expect(sendWorkspaceMessage).not.toHaveBeenCalled()
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom
      {workspaceId}
      room={competingRoom}
      agents={storyAgents}
      refreshAgents={async () => {
        competingRoom.setPendingSend(workspaceId, {
          content: '確認',
          requestId: 'newer',
          mentions: [researchId],
          selection: [researchId],
        })
        return storyAgents
      }}
    />
  </div>
</Story>

<Story
  name="Member changed while confirming a replacement"
  asChild
  play={async ({ canvas }) => {
    changeWorkspaceMembers.mockClear()
    replacePausedMember(researchId)
    await userEvent.click(await canvas.findByRole('button', { name: 'メンバーと詳細' }))
    const body = within(document.body)
    await userEvent.click(await body.findByRole('button', { name: 'reviewer に置き換える' }))
    await expect(replacementRoom.workspace?.members[0]?.agentId).toBe(
      '019abf00-0000-7000-8000-000000000013',
    )
    await expect(changeWorkspaceMembers).not.toHaveBeenCalled()
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom
      {workspaceId}
      room={replacementRoom}
      agents={storyAgents.slice(1)}
      refreshAgents={async () => {
        replacePausedMember('019abf00-0000-7000-8000-000000000013')
        return storyAgents.slice(1)
      }}
    />
  </div>
</Story>

<Story
  name="Edit one field"
  asChild
  parameters={{ viewport: { value: 'desktop' } }}
  play={async ({ canvas }) => {
    updateWorkspace.mockClear()
    await userEvent.click(await canvas.findByRole('button', { name: 'メンバーと詳細' }))
    const body = within(document.body)
    const drawer = within(await body.findByRole('dialog', { name: 'メンバーと詳細' }))
    await userEvent.click(drawer.getByRole('button', { name: 'ワークスペースを編集' }))
    const dialog = within(await body.findByRole('dialog', { name: 'ワークスペースを編集' }))
    const name = dialog.getByLabelText('名前')
    await userEvent.clear(name)
    await userEvent.type(name, '新しい名前')
    await userEvent.click(dialog.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updateWorkspace).toHaveBeenCalledTimes(1))
    await expect(updateWorkspace.mock.calls[0]).toMatchObject([{ name: '新しい名前' }])
    await expect(updateWorkspace.mock.calls[0]).not.toHaveProperty('0.instructions')
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={editRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="Failed reply explains why"
  asChild
  play={async ({ canvas }) => {
    await expect(
      canvas.getByText(/reviewer の返信に失敗しました。リクエストが集中しています。/),
    ).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '再試行' }))
    await expect(retryWorkspaceTurn).toHaveBeenCalledOnce()
  }}
  beforeEach={() => {
    retryWorkspaceTurn.mockClear()
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={failedRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="Message over the limit"
  asChild
  play={async ({ canvas }) => {
    longDraftRoom.setDraft(workspaceId, 'あ'.repeat(MESSAGE_CONTENT_MAX_LENGTH + 1))
    await expect(canvas.findByText(/文字以内に短くしてください/)).resolves.toBeVisible()
    await expect(canvas.getByRole('button', { name: '送信' })).toBeDisabled()
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={longDraftRoom} agents={storyAgents} />
  </div>
</Story>
