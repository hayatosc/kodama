<script module lang="ts">
  import { page } from '$app/state'
  import { defineMeta } from '@storybook/sveltekit'
  import { error } from '@sveltejs/kit'
  import { expect, fireEvent, fn, spyOn, userEvent, waitFor, within } from 'storybook/test'
  import { MESSAGE_CONTENT_MAX_LENGTH } from '#shared/config/message-limit.js'
  import { clearToasts, listToasts } from '#shared/ui/toast/index.js'
  import {
    changeWorkspaceMembers,
    mutateWorkspaceMemory,
    resetWorkspaceMemories,
    retryWorkspaceTurn,
    reviseWorkspaceMemory,
    sendWorkspaceMessage,
    setWorkspaceMemberParticipation,
    updateWorkspace,
    uploadWorkspaceFile,
  } from '#testing/workspace-remote.js'
  import { createWorkspaceRoomState } from '../model/room-state.svelte.js'
  import WorkspaceRoom from './WorkspaceRoom.svelte'

  const announced = fn()

  let pendingHistory = Promise.withResolvers<void>()

  const { Story } = defineMeta({
    title: 'Kodama/WorkspaceRoom',
    component: WorkspaceRoom,
    tags: ['autodocs'],
    parameters: { layout: 'fullscreen', docs: { story: { inline: false, height: '640px' } } },
  })

  async function showTab(name: string) {
    const body = within(document.body)
    const details = body.queryByRole('button', { name: 'メンバーと詳細' })
    if (details) await userEvent.click(details)
    await userEvent.click(await body.findByRole('tab', { name }))
    return body
  }
</script>

<script lang="ts">
  const ondirect = fn()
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

  const announcedRoom = roomFor('active')
  const longMessageRoom = roomFor('active')
  longMessageRoom.applyEvent({
    type: 'message',
    workspaceId,
    message: {
      seq: 3,
      messageId: 'm3',
      requestId: 'r3',
      actor: { kind: 'operator' },
      content: '議事録の一行です。\n'.repeat(40),
      mentions: [researchId, reviewerId, '019abf00-0000-7000-8000-000000000013'],
      createdAt: 3,
    },
  })
  longMessageRoom.applyEvent({
    type: 'message',
    workspaceId,
    message: {
      seq: 4,
      messageId: 'm4',
      requestId: 'r4',
      actor: { kind: 'agent', agentId: reviewerId, displayName: 'reviewer' },
      content: '期限を先に決めます。\n\n'.repeat(20),
      mentions: [],
      replyToMessageId: 'm1',
      createdAt: 4,
    },
  })
  const limitAgents = Array.from({ length: 11 }, (_, index) => ({
    agentId: `019abf00-0000-7000-8000-0000000001${String(index + 20)}`,
    kind: 'working' as const,
    displayName: `メンバー${index + 1}`,
    status: 'active' as const,
    desiredVersion: 1,
    appliedVersion: 1,
    pending: false,
    createdAt: 1,
    updatedAt: 1,
  }))

  function limitRoom() {
    const room = createWorkspaceRoomState()
    room.select(workspaceId)
    const members = Array.from({ length: 11 }, (_, index) => ({
      agentId: `019abf00-0000-7000-8000-0000000001${String(index + 20)}`,
      displayName: `メンバー${index + 1}`,
      status: 'active' as const,
      participation: 'normal' as const,
    }))
    room.applyEvent({
      type: 'snapshot',
      workspaceId,
      workspace: {
        workspaceId,
        name: '上限メンバー',
        status: 'active',
        members,
        revision: 1,
        lastMessageSeq: 0,
        unreadCount: 0,
        working: false,
        createdAt: 1,
        updatedAt: 1,
        instructions: '簡潔に返す。',
      },
      messages: [],
      turns: [],
      readPosition: 0,
    })
    return room
  }

  function participationRoom() {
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
            participation: 'proactive',
          },
          {
            agentId: reviewerId,
            displayName: 'reviewer',
            status: 'active',
            participation: 'quiet',
          },
        ],
        revision: 4,
        lastMessageSeq: 4,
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
          content: 'この計画の弱点とレビュー観点を挙げてください。',
          mentions: [researchId, reviewerId],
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
        {
          seq: 3,
          messageId: 'm3',
          requestId: 'r3',
          actor: { kind: 'operator' },
          content: '全員で方針を確認してください。',
          mentions: [],
          everyone: true,
          createdAt: 3,
        },
        {
          seq: 4,
          messageId: 'm4',
          requestId: 'r4',
          actor: { kind: 'agent', agentId: reviewerId, displayName: 'reviewer' },
          content: '評価指標は先に固定し、再現手順も併記しましょう。',
          mentions: [],
          replyToMessageId: 'm3',
          createdAt: 4,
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
        {
          turnId: 't2',
          messageId: 'm1',
          agentId: reviewerId,
          state: 'completed',
          attempt: 1,
          createdAt: 1,
        },
        {
          turnId: 't3',
          messageId: 'm3',
          agentId: reviewerId,
          state: 'completed',
          attempt: 1,
          createdAt: 3,
          resultMessageId: 'm4',
        },
      ],
      readPosition: 4,
    })
    return room
  }

  function composingRoom() {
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
          {
            agentId: reviewerId,
            displayName: 'reviewer',
            status: 'active',
            participation: 'normal',
          },
        ],
        revision: 5,
        lastMessageSeq: 1,
        unreadCount: 0,
        working: true,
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
          mentions: [],
          createdAt: 1,
        },
      ],
      turns: [
        {
          turnId: 't1',
          messageId: 'm1',
          agentId: researchId,
          state: 'running',
          attempt: 1,
          createdAt: 1,
          startedAt: 2,
        },
        {
          turnId: 't2',
          messageId: 'm1',
          agentId: reviewerId,
          state: 'running',
          attempt: 1,
          createdAt: 1,
          startedAt: 2,
          optional: true,
        },
      ],
      readPosition: 1,
    })
    return room
  }

  function declinedRoom() {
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
          {
            agentId: reviewerId,
            displayName: 'reviewer',
            status: 'active',
            participation: 'normal',
          },
        ],
        revision: 7,
        lastMessageSeq: 3,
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
          content: '全員で方針を確認してください。',
          mentions: [],
          everyone: true,
          createdAt: 1,
        },
        {
          seq: 2,
          messageId: 'm2',
          requestId: 'r2',
          actor: { kind: 'agent', agentId: researchId, displayName: 'research' },
          content: 'まず評価指標を固定する方針で進めましょう。',
          mentions: [],
          replyToMessageId: 'm1',
          createdAt: 2,
        },
        {
          seq: 3,
          messageId: 'm3',
          requestId: 'r3',
          actor: { kind: 'operator' },
          content: '追加の調査をお願いします。',
          mentions: [researchId],
          createdAt: 3,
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
        {
          turnId: 't2',
          messageId: 'm1',
          agentId: reviewerId,
          state: 'completed',
          attempt: 1,
          createdAt: 1,
          optional: true,
          declined: true,
        },
        {
          turnId: 't3',
          messageId: 'm3',
          agentId: researchId,
          state: 'cancelled',
          attempt: 1,
          createdAt: 3,
        },
      ],
      readPosition: 3,
    })
    return room
  }

  function receiptRoom(interrupted: boolean) {
    const workspace = roomFor('active').workspace
    if (!workspace) throw new Error('Missing workspace')
    const message = (seq: number) => ({
      seq,
      messageId: `post-${seq}`,
      requestId: `request-${seq}`,
      actor: { kind: 'operator' as const },
      content: `依頼 ${seq}`,
      mentions: [],
      createdAt: seq,
    })
    let first = true
    const room = createWorkspaceRoomState(async () => ({
      markWorkspaceRead: async () => undefined,
      workspaceHistory: () => ({
        current: { messages: [message(1)], turns: [], readPosition: 1 },
        refresh: async () => {
          if (!first) return
          first = false
          if (interrupted) throw new Error('offline')
          await pendingHistory.promise
        },
      }),
    }))
    room.select(workspaceId)
    room.applyEvent({
      type: 'snapshot',
      workspaceId,
      workspace: { ...workspace, lastMessageSeq: 31 },
      messages: Array.from({ length: 30 }, (_, index) => message(index + 2)),
      turns: [],
      readPosition: 1,
    })
    return room
  }
  const retryRoom = receiptRoom(true)
  const returningRoom = receiptRoom(false)
  const activeRoom = roomFor('active')
  const lostRecipientRoom = roomFor('active')
  const uncertainRoom = roomFor('active')
  const pickerRoom = roomFor('active')
  const leavingRoom = roomFor('active')
  let left = $state(false)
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
  const missingModelRoom = roomFor('active')
  missingModelRoom.applyEvent({
    type: 'turn',
    workspaceId,
    turn: {
      turnId: 't2',
      messageId: 'm1',
      agentId: reviewerId,
      state: 'failed',
      attempt: 1,
      createdAt: 1,
      error: 'OpenAI API error (404): {"code":"model_not_found"}',
    },
  })
  const onchoosemodel = fn()
  const longDraftRoom = roomFor('active')
  const longRoom = roomFor('active')
  for (let seq = 3; seq <= 40; seq++) {
    longRoom.applyEvent({
      type: 'message',
      workspaceId,
      message: {
        seq,
        messageId: `m${seq}`,
        requestId: `r${seq}`,
        actor: { kind: 'operator' },
        content: `確認事項 ${seq}`,
        mentions: [],
        createdAt: seq,
      },
    })
  }
  const instantRoom = roomFor('active')
  const attachingRoom = roomFor('active')
  const fileOnlyRoom = roomFor('active')
  attachingRoom.applyEvent({
    type: 'message',
    workspaceId,
    message: {
      seq: 3,
      messageId: 'm3',
      requestId: 'r3',
      actor: { kind: 'operator' },
      content: 'この議事録の宿題をまとめて',
      files: [{ fileId: 'file-7', filename: '秋祭り実行委員会_議事録_2026年10月8日_最終版.md' }],
      mentions: [],
      createdAt: 3,
    },
  })
  const queuedRoom = roomFor('active')
  for (const [slot, agentId] of [researchId, reviewerId].entries()) {
    queuedRoom.applyEvent({
      type: 'turn',
      workspaceId,
      turn: {
        turnId: `queued-${slot}`,
        messageId: 'm1',
        agentId,
        state: 'pending',
        attempt: 2,
        createdAt: 3,
        slot,
      },
    })
  }

  const pausedRecipientRoom = roomFor('active')
  const participation = participationRoom()
  const limit = limitRoom()
  const composing = composingRoom()
  const declined = declinedRoom()
  function replacePausedMember(agentId: string) {
    const workspace = replacementRoom.workspace
    if (!workspace) throw new Error('Missing workspace')
    replacementRoom.setWorkspace({
      ...workspace,
      revision: workspace.revision + 1,
      members: [{ agentId, displayName: 'paused', status: 'paused', participation: 'normal' }],
    })
  }
</script>

{#snippet room()}
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={activeRoom} agents={storyAgents} {ondirect} />
  </div>
{/snippet}

<Story
  name="Default"
  template={room}
  play={async ({ canvasElement }) => {
    await waitFor(() => {
      const reply = canvasElement.querySelector<HTMLElement>('[data-role="peer"]')
      if (!reply) throw new Error('No reply yet')
      expect(within(reply).getByRole('link', { name: /と直接話す$/ })).toHaveAttribute(
        'href',
        expect.stringContaining('/agents/'),
      )
    })
    ondirect.mockClear()
    const [ask] = within(canvasElement).getAllByRole('button', { name: '個別の会話で頼む' })
    if (!ask) throw new Error('No hand-over button')
    await userEvent.click(ask)
    await waitFor(() =>
      expect(ondirect).toHaveBeenCalledWith(researchId, 'この計画の弱点を挙げてください。', []),
    )
  }}
/>

<Story
  name="Recipient picker"
  template={room}
  play={async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: '宛先を選択' }))
    await canvas.findByRole('group', { name: '宛先' })
  }}
/>

<Story
  name="Work"
  template={room}
  play={async () => {
    await showTab('作業')
  }}
/>
<Story
  name="Files"
  template={room}
  play={async () => {
    await showTab('資料')
  }}
/>
<Story
  name="Room settings"
  template={room}
  play={async () => {
    await showTab('設定')
  }}
/>

<Story
  name="Edit workspace"
  template={room}
  play={async () => {
    const body = await showTab('設定')
    await userEvent.click(await body.findByRole('button', { name: 'ワークスペースを編集' }))
    await body.findByRole('dialog', { name: 'ワークスペースを編集' })
  }}
/>

<Story
  asChild
  name="Receipt after a history retry"
  tags={['!dev', '!autodocs']}
  play={async ({ canvas }) => {
    const previous = new URL(page.url.href)
    try {
      page.url = new URL('?message=post-1', previous)
      await canvas.findByRole('button', { name: '最新へ' })
      await userEvent.click(
        await canvas.findByRole('button', { name: '以前のメッセージを読み込む' }),
      )
      const post = await canvas.findByText('依頼 1')
      await waitFor(() => expect(post.getBoundingClientRect().top).toBeGreaterThan(0))
      await expect(post.getBoundingClientRect().bottom).toBeLessThan(window.innerHeight)
    } finally {
      page.url = previous
    }
  }}
>
  <div class="flex h-dvh flex-col">
    <WorkspaceRoom {workspaceId} room={retryRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  asChild
  name="Receipt restored during a pending history request"
  tags={['!dev', '!autodocs']}
  play={async ({ canvas }) => {
    const previous = new URL(page.url.href)
    pendingHistory = Promise.withResolvers<void>()
    try {
      const receipt = new URL('?message=post-1', previous)
      page.url = receipt
      await canvas.findByRole('button', { name: '読み込み中…' })
      page.url = previous
      await waitFor(() => expect(canvas.queryByRole('button', { name: '最新へ' })).toBeNull())
      page.url = receipt
      await canvas.findByRole('button', { name: '最新へ' })
      pendingHistory.resolve()
      const post = await canvas.findByText('依頼 1')
      await waitFor(() => expect(post.getBoundingClientRect().top).toBeGreaterThan(0))
      await expect(post.getBoundingClientRect().bottom).toBeLessThan(window.innerHeight)
    } finally {
      pendingHistory.resolve()
      page.url = previous
    }
  }}
>
  <div class="flex h-dvh flex-col">
    <WorkspaceRoom {workspaceId} room={returningRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="Named before it loads"
  asChild
  play={async ({ canvas }) => {
    await expect(canvas.getByRole('heading', { level: 1, name: '別室' })).toBeVisible()
    const details = canvas.queryByRole('button', { name: 'メンバーと詳細' })
    if (!details?.checkVisibility()) return
    await userEvent.click(details)
    const dialog = await within(document.body).findByRole('dialog', { name: 'メンバーと詳細' })
    await expect(within(dialog).getByText('メンバーと詳細を読み込んでいます')).toBeInTheDocument()
  }}
>
  <WorkspaceRoom {workspaceId} name="別室" room={createWorkspaceRoomState()} agents={storyAgents} />
</Story>

<Story
  name="Archived"
  asChild
  play={async ({ canvas }) => {
    await canvas.findByText('アーカイブ済みのため新しいメッセージは送れません。')
    await expect(canvas.queryByRole('button', { name: 'ワークスペースを編集' })).toBeNull()
    const details = canvas.queryByRole('button', { name: 'メンバーと詳細' })
    if (details) await userEvent.click(details)
    const members = await within(document.body).findByRole('complementary', {
      name: 'メンバーと詳細',
    })
    await expect(
      within(members).getByRole('link', { name: 'research と直接話す' }),
    ).toHaveAttribute('href', expect.stringContaining('/agents/'))
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={archivedRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="Choose recipients without sending"
  tags={['!dev', '!autodocs']}
  parameters={{ layout: 'fullscreen' }}
  asChild
  play={async ({ canvas }) => {
    const trigger = await canvas.findByRole('button', { name: '宛先を選択' })
    sendWorkspaceMessage.mockClear()
    await expect(canvas.queryByRole('button', { name: 'research' })).toBeNull()
    await expect(canvas.queryByRole('button', { name: '全員' })).toBeNull()
    const composer = canvas.getByRole('textbox', { name: 'メッセージ' })
    await userEvent.type(composer, '比較{Shift>}{Enter}{/Shift}確認')
    await userEvent.click(trigger)
    const picker = await canvas.findByRole('group', { name: '宛先' })
    await waitFor(() => {
      expect(picker.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        composer.getBoundingClientRect().top,
      )
    })
    await userEvent.click(await canvas.findByRole('button', { name: 'research' }))
    await expect(trigger).toHaveTextContent('@research')
    await userEvent.click(canvas.getByRole('button', { name: 'reviewer' }))
    await expect(trigger).toHaveTextContent('@2人')
    await userEvent.click(canvas.getByRole('button', { name: '完了' }))
    await expect(composer).toHaveFocus()
    await expect(composer).toHaveValue('比較\n確認')
    await userEvent.click(trigger)
    await userEvent.click(await canvas.findByRole('button', { name: '全員' }))
    await expect(trigger).toHaveTextContent('@全員')
    await userEvent.click(canvas.getByRole('button', { name: 'reviewer', pressed: false }))
    await expect(trigger).toHaveTextContent('@reviewer')
    await userEvent.click(canvas.getByRole('button', { name: 'reviewer', pressed: true }))
    await expect(trigger).toHaveAccessibleName('宛先を選択')
    await userEvent.keyboard('{Escape}')
    await expect(sendWorkspaceMessage).not.toHaveBeenCalled()
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={activeRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="Member participation"
  asChild
  play={async ({ canvas }) => {
    const body = within(document.body)
    const details = canvas.queryByRole('button', { name: 'メンバーと詳細' })
    if (details) await userEvent.click(details)
    const select = await body.findByRole('combobox', { name: 'research の参加スタイル' })
    setWorkspaceMemberParticipation.mockClear()
    select.focus()
    await userEvent.selectOptions(select, 'proactive')
    await userEvent.selectOptions(select, 'quiet')
    await waitFor(() => expect(select).toHaveValue('quiet'))
    await expect(select).toHaveAccessibleDescription('専門に近い話題を中心に参加します')
    await expect(setWorkspaceMemberParticipation).toHaveBeenLastCalledWith(
      expect.objectContaining({ agentId: researchId, participation: 'quiet' }),
    )
    expect(document.activeElement).toBe(select)
    for (const control of [select, body.getByRole('button', { name: 'research を外す' })]) {
      const { x, y, width, height } = control.getBoundingClientRect()
      await expect(control.contains(document.elementFromPoint(x + width / 2, y + height / 2))).toBe(
        true,
      )
    }
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={participation} agents={storyAgents} />
  </div>
</Story>

<Story name="Reply in progress" asChild>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={composing} agents={storyAgents} />
  </div>
</Story>

<Story name="Declined and stopped replies" asChild>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={declined} agents={storyAgents} />
  </div>
</Story>

<Story
  name="Recipient limit"
  parameters={{ layout: 'fullscreen' }}
  asChild
  play={async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: '宛先を選択' }))
    const screen = within(await canvas.findByRole('group', { name: '宛先' }))
    const option = (name: string) => screen.getByRole('button', { name })
    for (let index = 1; index <= 10; index++) {
      const target = option(`メンバー${index}`)
      await userEvent.click(target)
      await waitFor(() => expect(target.getAttribute('aria-pressed')).toBe('true'))
    }
    const hint = screen.getByText(/選択できる宛先は最大10人/)
    await waitFor(() => expect(hint).toBeVisible())
    expect(hint.closest('.overflow-x-auto')).toBeNull()
    const hintBox = hint.getBoundingClientRect()
    expect(hintBox.left).toBeGreaterThanOrEqual(0)
    expect(hintBox.right).toBeLessThanOrEqual(window.innerWidth)
    const eleventh = option('メンバー11')
    expect(eleventh.hasAttribute('disabled')).toBe(true)
    expect(eleventh.getAttribute('aria-pressed')).toBe('false')
    const first = option('メンバー1')
    await userEvent.click(first)
    await waitFor(() => expect(first.getAttribute('aria-pressed')).toBe('false'))
    expect(eleventh.hasAttribute('disabled')).toBe(false)
    await userEvent.click(eleventh)
    await waitFor(() => expect(eleventh.getAttribute('aria-pressed')).toBe('true'))
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={limit} agents={limitAgents} />
  </div>
</Story>

<Story
  name="Workspace memory"
  template={room}
  play={async () => {
    const body = await showTab('設定')
    await userEvent.click(await body.findByRole('button', { name: '記憶' }))
    await body.findByRole('dialog', { name: 'ワークスペースの記憶' })
  }}
/>

<Story
  name="MemoryPanel"
  tags={['!dev', '!autodocs']}
  asChild
  play={async ({ canvas }) => {
    resetWorkspaceMemories()
    const details = canvas.queryByRole('button', { name: 'メンバーと詳細' })
    if (details) await userEvent.click(details)
    const screen = within(document.body)
    await userEvent.click(await screen.findByRole('tab', { name: '設定' }))
    await userEvent.click(await screen.findByRole('button', { name: '記憶' }))
    await expect(await screen.findByText('ワークスペースの記憶')).toBeVisible()
    await expect(screen.getByRole('searchbox', { name: '記憶を検索' })).not.toHaveFocus()
    await expect(screen.getByText('このワークスペース')).toBeVisible()
    await expect(screen.getByText('共有')).toBeVisible()
    await expect(screen.getByText('この比較では企業向け専用製品を除外する。')).toBeVisible()
    expect(screen.getAllByText(/あなたの発言/).length).toBeGreaterThan(0)
    expect(screen.queryByText(/#\d/)).toBeNull()
    await expect(screen.getByText('出典: research との個別の会話')).toBeVisible()
    const dmCard = screen.getByText('レポートは箇条書きで簡潔に書く。').closest('li')
    if (dmCard === null) throw new Error('Missing DM memory card')
    await userEvent.click(within(dmCard).getByRole('button', { name: '出典を開く' }))
    await expect(await screen.findByText('research との個別の会話')).toBeVisible()
    await expect(screen.getByText('「企業向け専用製品は対象外です。」')).toBeVisible()
    const memoryDialog = within(screen.getByRole('dialog', { name: 'ワークスペースの記憶' }))
    await userEvent.type(memoryDialog.getByRole('searchbox', { name: '記憶を検索' }), '箇条書き')
    await expect(memoryDialog.getAllByRole('listitem')).toHaveLength(1)
    await userEvent.clear(memoryDialog.getByRole('searchbox', { name: '記憶を検索' }))
    await userEvent.click(within(dmCard).getByRole('button', { name: 'この記憶を編集' }))
    const memoryContent = memoryDialog.getByLabelText('記憶の内容')
    await expect(memoryContent).toHaveFocus()
    await fireEvent.input(memoryContent, { target: { value: `${'あ'.repeat(2_000)}    ` } })
    await expect(memoryDialog.getByRole('button', { name: '保存' })).toBeEnabled()
    await fireEvent.input(memoryContent, { target: { value: 'あ'.repeat(2_001) } })
    await expect(memoryDialog.getByText(/2,000文字以内/)).toBeVisible()
    await expect(memoryDialog.getByRole('button', { name: '保存' })).toBeDisabled()
    await userEvent.keyboard('{Escape}')
    await expect(memoryDialog.queryByLabelText('記憶の内容')).toBeNull()
    await expect(within(dmCard).getByRole('button', { name: 'この記憶を編集' })).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await fireEvent.input(memoryDialog.getByLabelText('記憶の内容'), {
      target: { value: '書きかけの内容' },
    })
    await userEvent.click(memoryDialog.getByLabelText('閉じる'))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'ワークスペースの記憶' })).toBeNull(),
    )
    await userEvent.click(screen.getByRole('button', { name: '記憶' }))
    await expect(await screen.findByText('ワークスペースの記憶')).toBeVisible()
    await waitFor(() => expect(screen.queryByRole('button', { name: '出典を閉じる' })).toBeNull())
    await expect(memoryDialog.getByLabelText('記憶の内容')).toHaveValue('書きかけの内容')
    reviseWorkspaceMemory('mem-agent-1', '別の場所で変わった内容')
    await expect(await memoryDialog.findByText('別の場所で変わった内容')).toBeVisible()
    await expect(memoryDialog.getByRole('button', { name: '上書き保存' })).toBeEnabled()
    mutateWorkspaceMemory.mockClear()
    await userEvent.type(memoryDialog.getByLabelText('記憶の内容'), '{Control>}{Enter}{/Control}')
    await waitFor(() =>
      expect(mutateWorkspaceMemory).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'correct', content: '書きかけの内容' }),
      ),
    )
    await waitFor(() => expect(memoryDialog.queryByLabelText('記憶の内容')).toBeNull())
    mutateWorkspaceMemory.mockClear()
    await userEvent.click(within(dmCard).getByRole('button', { name: 'この記憶を削除' }))
    const confirm = within(await screen.findByRole('alertdialog'))
    await expect(mutateWorkspaceMemory).not.toHaveBeenCalled()
    await userEvent.click(confirm.getByRole('button', { name: '削除' }))
    await waitFor(() =>
      expect(mutateWorkspaceMemory).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'delete', memoryId: 'mem-agent-1' }),
      ),
    )
  }}
>
  <div class="h-dvh">
    <WorkspaceRoom {workspaceId} room={activeRoom} agents={[]} />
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
  tags={['!dev', '!autodocs']}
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
  tags={['!dev', '!autodocs']}
  asChild
  play={async ({ canvas }) => {
    sendWorkspaceMessage
      .mockClear()
      .mockRejectedValueOnce(refusal('workspace_member_selection_required: no eligible recipients'))
      .mockRejectedValueOnce(new Error('Failed to fetch'))
    const composer = canvas.getByRole('textbox', { name: 'メッセージ' })
    await userEvent.type(composer, '確認{Enter}')
    await userEvent.click(await canvas.findByRole('button', { name: /reviewer\s*に送信/ }))
    await waitFor(() => expect(sendWorkspaceMessage).toHaveBeenCalledTimes(2))
    await userEvent.click(canvas.getByRole('button', { name: '宛先を選択' }))
    await userEvent.click(await canvas.findByRole('button', { name: 'reviewer' }))
    await userEvent.type(composer, '{Enter}')
    await waitFor(() => expect(sendWorkspaceMessage).toHaveBeenCalledTimes(3))
    await expect(sendWorkspaceMessage.mock.calls[2]).toEqual(sendWorkspaceMessage.mock.calls[1])
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={pickerRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="Leaving the room does not drop a message being sent"
  tags={['!dev', '!autodocs']}
  asChild
  play={async ({ canvas }) => {
    sendWorkspaceMessage.mockClear()
    const saving = Promise.withResolvers<void>()
    void leavingRoom.queueParticipationSave(workspaceId, researchId, () => saving.promise)
    await userEvent.type(await canvas.findByRole('textbox', { name: 'メッセージ' }), '確認{Enter}')
    await expect(canvas.getByText('送信中')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '部屋を離れる' }))
    await waitFor(() => expect(canvas.queryByRole('textbox', { name: 'メッセージ' })).toBeNull())
    await userEvent.click(canvas.getByRole('button', { name: '部屋に戻る' }))
    await expect(await canvas.findByText('送信中')).toBeVisible()
    const composer = canvas.getByRole('textbox', { name: 'メッセージ' })
    await userEvent.type(composer, '次の文{Enter}')
    saving.resolve()
    await waitFor(() => expect(canvas.queryByText('送信中')).toBeNull())
    await expect(sendWorkspaceMessage).toHaveBeenCalledOnce()
    await expect(composer).toHaveValue('次の文')
  }}
>
  <div class="flex h-dvh">
    <button type="button" onclick={() => (left = !left)}>
      {left ? '部屋に戻る' : '部屋を離れる'}
    </button>
    {#if !left}
      <WorkspaceRoom {workspaceId} room={leavingRoom} agents={storyAgents} />
    {/if}
  </div>
</Story>

<Story
  name="Replacing the only paused member"
  tags={['!dev', '!autodocs']}
  asChild
  play={async ({ canvas }) => {
    changeWorkspaceMembers.mockClear()
    replacePausedMember(researchId)
    await userEvent.click(await canvas.findByRole('button', { name: 'メンバーと詳細' }))
    const body = within(document.body)
    await userEvent.click(await body.findByRole('button', { name: 'reviewer に置き換える' }))
    await expect(changeWorkspaceMembers).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        memberIds: [reviewerId],
        expectedMemberIds: [researchId],
      }),
    )
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={replacementRoom} agents={storyAgents.slice(1)} />
  </div>
</Story>

<Story
  name="Member paused since the room opened"
  asChild
  play={async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'メンバーと詳細' }))
    const body = within(document.body)
    await expect(await body.findByText('一時停止中')).toBeVisible()
    await expect(body.getByRole('button', { name: 'research を再開' })).toBeVisible()
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom
      {workspaceId}
      room={activeRoom}
      agents={storyAgents.map((agent) =>
        agent.agentId === researchId ? { ...agent, status: 'paused' as const } : agent,
      )}
      onagentchanged={async () => {}}
    />
  </div>
</Story>

<Story
  name="Send retry after one recipient paused"
  tags={['!dev', '!autodocs']}
  asChild
  parameters={{
    docs: {
      description: {
        story: 'A lost response repeats the same request even if one of its recipients paused.',
      },
    },
  }}
  play={async ({ canvas }) => {
    const send = sendWorkspaceMessage
    send.mockClear()
    send.mockRejectedValueOnce(new Error('Failed to fetch'))
    send.mockRejectedValueOnce(new Error('Failed to fetch'))
    await userEvent.click(await canvas.findByRole('button', { name: '宛先を選択' }))
    await userEvent.click(await canvas.findByRole('button', { name: /^research$/ }))
    await userEvent.click(await canvas.findByRole('button', { name: /^reviewer$/ }))
    const composer = canvas.getByRole('textbox', { name: 'メッセージ' })
    await userEvent.type(composer, '確認{Enter}')
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    pausedRecipientRoom.setAgentRegistry([researchId])
    await expect(pausedRecipientRoom.mentions(workspaceId)).toEqual([researchId])
    await userEvent.type(composer, '{Enter}')
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    await expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={pausedRecipientRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="Edit one field"
  tags={['!dev', '!autodocs']}
  asChild
  parameters={{ viewport: { value: 'desktop' } }}
  play={async ({ canvas }) => {
    updateWorkspace.mockClear()
    await userEvent.click(await canvas.findByRole('button', { name: 'メンバーと詳細' }))
    const body = within(document.body)
    const drawer = within(await body.findByRole('dialog', { name: 'メンバーと詳細' }))
    await userEvent.click(drawer.getByRole('tab', { name: '設定' }))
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
  name="Failed reply needs another model"
  asChild
  play={async ({ canvas }) => {
    onchoosemodel.mockClear()
    await userEvent.click(canvas.getByRole('button', { name: 'モデルを変更' }))
    await expect(onchoosemodel).toHaveBeenCalledWith(reviewerId)
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={missingModelRoom} agents={storyAgents} {onchoosemodel} />
  </div>
</Story>

<Story
  name="Long conversation scrolls inside the page"
  asChild
  play={async ({ canvas }) => {
    await expect(await canvas.findByText('確認事項 40')).toBeInTheDocument()
    await expect(document.documentElement.scrollHeight).toBeLessThanOrEqual(window.innerHeight)
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={longRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="A sent message appears at once"
  asChild
  play={async ({ canvas }) => {
    const reply = Promise.withResolvers<never>()
    sendWorkspaceMessage.mockClear().mockReturnValueOnce(reply.promise)
    const composer = await canvas.findByRole('textbox', { name: 'メッセージ' })
    await userEvent.type(composer, '先に表示{Enter}')
    await expect(await canvas.findByText('先に表示')).toBeVisible()
    await expect(canvas.getByText('送信中')).toBeVisible()
    await expect(composer).toHaveValue('')
    await expect(instantRoom.draft(workspaceId)).toBe('先に表示')
    await userEvent.type(composer, '続き')
    reply.reject(new Error('Failed to fetch'))
    await waitFor(() => expect(composer).toHaveValue('先に表示\n続き'))
    await expect(canvas.queryByText('送信中')).toBeNull()
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={instantRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="Attached files stay with the message until it is sent"
  asChild
  play={async ({ canvas, canvasElement }) => {
    clearToasts()
    uploadWorkspaceFile.mockClear()
    sendWorkspaceMessage.mockClear().mockRejectedValueOnce(new Error('Failed to fetch'))
    const picker = canvasElement.querySelector('form input[type="file"]')
    if (!(picker instanceof HTMLInputElement)) throw new Error('Missing file input')
    const file = new File(['a'], '見積.csv', { type: 'text/csv' })
    await userEvent.upload(picker, [file, new File(['b'], '不要.txt', { type: 'text/plain' })])
    await userEvent.click(await canvas.findByRole('button', { name: '不要.txtを取り消す' }))
    const composer = canvas.getByRole('textbox', { name: 'メッセージ' })
    await userEvent.type(composer, '合計は？{Enter}')
    await waitFor(() => expect(sendWorkspaceMessage).toHaveBeenCalledTimes(1))
    await expect(await canvas.findByRole('button', { name: '見積.csvを取り消す' })).toBeVisible()
    await expect(canvas.getByRole('alert')).toHaveTextContent('送信できませんでした。')
    await expect(listToasts()).toHaveLength(0)
    await userEvent.type(composer, '{Enter}')
    await waitFor(() => expect(sendWorkspaceMessage).toHaveBeenCalledTimes(2))
    await expect(uploadWorkspaceFile).toHaveBeenCalledTimes(1)
    await expect(sendWorkspaceMessage.mock.calls[1]).toEqual(sendWorkspaceMessage.mock.calls[0])
    await expect(sendWorkspaceMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ content: '合計は？', fileIds: ['file-1'] }),
    )
    await waitFor(() =>
      expect(canvas.queryByRole('button', { name: '見積.csvを取り消す' })).toBeNull(),
    )
    await expect(canvas.queryByRole('alert')).toBeNull()
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={attachingRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="A file can be sent without any text"
  asChild
  play={async ({ canvas, canvasElement }) => {
    sendWorkspaceMessage.mockClear()
    const send = await canvas.findByRole('button', { name: '送信' })
    await expect(send).toBeDisabled()
    const picker = canvasElement.querySelector('form input[type="file"]')
    if (!(picker instanceof HTMLInputElement)) throw new Error('Missing file input')
    await userEvent.upload(picker, new File(['a'], '見積.csv', { type: 'text/csv' }))
    await waitFor(() => expect(send).toBeEnabled())
    await userEvent.click(send)
    await waitFor(() =>
      expect(sendWorkspaceMessage).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ content: '', fileIds: ['file-1'] }),
      ),
    )
    ondirect.mockClear()
    fileOnlyRoom.applyEvent({
      type: 'message',
      workspaceId,
      message: {
        messageId: 'file-only',
        requestId: 'file-only',
        seq: 90,
        actor: { kind: 'operator' },
        content: '',
        files: [{ fileId: 'file-1', filename: '見積.csv' }],
        mentions: [],
        createdAt: 90,
      },
    })
    fileOnlyRoom.applyEvent({
      type: 'message',
      workspaceId,
      message: {
        messageId: 'file-only-answer',
        requestId: 'file-only-answer',
        seq: 91,
        actor: { kind: 'agent', agentId: researchId, displayName: 'research' },
        content: '見積を確認しました。',
        replyToMessageId: 'file-only',
        mentions: [],
        createdAt: 91,
      },
    })
    const answer = (await canvas.findByText('見積を確認しました。')).closest('li')
    if (answer === null) throw new Error('Missing answer')
    await expect(within(answer).queryByRole('button', { name: '作業を依頼' })).toBeNull()
    await userEvent.click(within(answer).getByRole('button', { name: '個別の会話で頼む' }))
    await waitFor(() =>
      expect(ondirect).toHaveBeenCalledWith(researchId, '', [
        expect.objectContaining({ filename: '見積.csv', size: 4 }),
      ]),
    )
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={fileOnlyRoom} agents={storyAgents} {ondirect} />
  </div>
</Story>

<Story
  name="Disconnected"
  asChild
  play={async ({ canvas }) => {
    await expect(await canvas.findByText('会話の更新が途切れています')).toBeVisible()
    await expect(canvas.getByRole('textbox', { name: 'メッセージ' })).toBeEnabled()
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={activeRoom} agents={storyAgents} disconnected />
  </div>
</Story>

<Story
  name="Only the next speaker is shown"
  asChild
  play={async ({ canvas }) => {
    await expect(await canvas.findByText('research が返信中…')).toBeVisible()
    await expect(canvas.queryByText('reviewer が返信中…')).toBeNull()
    queuedRoom.applyEvent({
      type: 'turn_reset',
      workspaceId,
      turnId: 'queued-0',
      tool: 'web_search',
    })
    await expect(await canvas.findByText('research がウェブ検索中…')).toBeVisible()
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={queuedRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="New replies are announced and can be copied"
  asChild
  beforeEach={() => {
    const original = document.ariaNotify
    document.ariaNotify = announced
    announced.mockClear()
    return () => {
      document.ariaNotify = original
    }
  }}
  play={async ({ canvas }) => {
    await expect(await canvas.findByRole('region', { name: '会話履歴' })).toBeVisible()
    await expect(announced).not.toHaveBeenCalled()
    announcedRoom.applyEvent({
      type: 'message',
      workspaceId,
      message: {
        seq: 3,
        messageId: 'm3',
        requestId: 'r3',
        actor: { kind: 'agent', agentId: reviewerId, displayName: 'reviewer' },
        content: '**期限**を先に決めます。',
        mentions: [],
        replyToMessageId: 'm1',
        createdAt: 3,
      },
    })
    await waitFor(() =>
      expect(announced).toHaveBeenCalledExactlyOnceWith(
        'reviewerの応答が届きました。期限を先に決めます。',
      ),
    )
    const write = spyOn(navigator.clipboard, 'write').mockResolvedValue()
    await userEvent.click(canvas.getByRole('button', { name: 'reviewerの返信をコピー' }))
    await waitFor(() => expect(write).toHaveBeenCalledOnce())
    const item = write.mock.calls[0]?.[0][0]
    await expect(await (await item?.getType('text/plain'))?.text()).toBe('期限を先に決めます。')
    write.mockRestore()
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={announcedRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="Long message to several members"
  asChild
  play={async ({ canvas }) => {
    await expect(await canvas.findByText(/^宛先: @research @reviewer @/)).toBeVisible()
    const expand = await canvas.findByRole('button', { name: '全文を表示' })
    const body = document.getElementById(expand.getAttribute('aria-controls') ?? '')
    const folded = body?.clientHeight ?? 0
    await userEvent.click(expand)
    await expect(canvas.getByRole('button', { name: '本文を折りたたむ' })).toBeVisible()
    await expect(body?.clientHeight).toBeGreaterThan(folded * 2)
    const original = canvas.getAllByRole('listitem')[0]
    const region = canvas.getByRole('region', { name: '会話履歴' })
    const hiddenAbove = () =>
      (original?.getBoundingClientRect().bottom ?? 0) <= region.getBoundingClientRect().top
    await expect(hiddenAbove()).toBe(true)
    await userEvent.click(canvas.getByRole('button', { name: /への返信: / }))
    await expect(original).toHaveFocus()
    await expect(hiddenAbove()).toBe(false)
  }}
>
  <div class="flex h-dvh">
    <WorkspaceRoom {workspaceId} room={longMessageRoom} agents={storyAgents} />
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
