<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { error } from '@sveltejs/kit'
  import { expect, fireEvent, mocked, userEvent, waitFor, within } from 'storybook/test'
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

  const activeRoom = roomFor('active')
  const lostRecipientRoom = roomFor('active')
  const uncertainRoom = roomFor('active')
  const pausedRecipientRoom = roomFor('active')
  const editRoom = roomFor('active')
  const archivedRoom = roomFor('archived')
  const participation = participationRoom()
  const limit = limitRoom()
  const composing = composingRoom()
  const declined = declinedRoom()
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
  name="ParticipationAndMentions"
  asChild
  play={async ({ canvas }) => {
    const findFocusable = (): HTMLSelectElement | undefined => {
      const selects = canvas
        .getAllByLabelText('research の参加スタイル')
        .filter((element): element is HTMLSelectElement => element instanceof HTMLSelectElement)
      for (const candidate of selects) {
        candidate.focus()
        if (document.activeElement === candidate) return candidate
      }
      return undefined
    }
    let select = findFocusable()
    if (select === undefined) {
      await userEvent.click(canvas.getByRole('button', { name: 'メンバーと詳細' }))
      await waitFor(() => expect(findFocusable()).toBeDefined())
      select = findFocusable()
    }
    if (select === undefined) throw new Error('Expected a focusable select element')
    select.focus()
    await userEvent.selectOptions(select, 'proactive')
    await userEvent.selectOptions(select, 'quiet')
    await waitFor(() => expect(select.value).toBe('quiet'))
    expect(document.activeElement).toBe(select)
  }}
>
  <div class="h-dvh">
    <WorkspaceRoom {workspaceId} room={participation} agents={storyAgents} />
  </div>
</Story>

<Story name="ComposingAndStop" asChild>
  <div class="h-dvh">
    <WorkspaceRoom {workspaceId} room={composing} agents={storyAgents} />
  </div>
</Story>

<Story name="DeclinedAndStopped" asChild>
  <div class="h-dvh">
    <WorkspaceRoom {workspaceId} room={declined} agents={storyAgents} />
  </div>
</Story>

<Story
  name="MentionLimit"
  parameters={{ layout: 'fullscreen' }}
  asChild
  play={async ({ canvas }) => {
    const screen = within(document.body)
    const chip = (name: string): HTMLElement | undefined =>
      screen
        .getAllByRole('button', { name })
        .find((element): element is HTMLElement => element.getClientRects().length > 0)
    if (chip('メンバー1') === undefined) {
      await userEvent.click(canvas.getByRole('button', { name: 'メンバーと詳細' }))
      await waitFor(() => expect(chip('メンバー1')).toBeDefined())
    }
    for (let index = 1; index <= 10; index++) {
      const target = chip(`メンバー${index}`)
      if (target === undefined) throw new Error('Missing member chip')
      await userEvent.click(target)
      await waitFor(() => expect(target.getAttribute('aria-pressed')).toBe('true'))
    }
    const hint = screen.getByText(/選択できる宛先は最大10人/)
    await waitFor(() => expect(hint).toBeVisible())
    expect(hint.closest('.overflow-x-auto')).toBeNull()
    const hintBox = hint.getBoundingClientRect()
    expect(hintBox.left).toBeGreaterThanOrEqual(0)
    expect(hintBox.right).toBeLessThanOrEqual(window.innerWidth)
    const eleventh = chip('メンバー11')
    if (eleventh === undefined) throw new Error('Missing eleventh chip')
    expect(eleventh.hasAttribute('disabled')).toBe(true)
    expect(eleventh.getAttribute('aria-pressed')).toBe('false')
    const first = chip('メンバー1')
    if (first === undefined) throw new Error('Missing first chip')
    await userEvent.click(first)
    await waitFor(() => expect(first.getAttribute('aria-pressed')).toBe('false'))
    expect(eleventh.hasAttribute('disabled')).toBe(false)
    await userEvent.click(eleventh)
    await waitFor(() => expect(eleventh.getAttribute('aria-pressed')).toBe('true'))
  }}
>
  <div class="h-dvh">
    <WorkspaceRoom {workspaceId} room={limit} agents={limitAgents} />
  </div>
</Story>

<Story
  name="MemoryPanel"
  asChild
  play={async ({ canvas }) => {
    await canvas.getByRole('button', { name: 'メンバーと詳細' }).click()
    const screen = within(document.body)
    await screen.findByRole('dialog', { name: 'メンバーと詳細' })
    await screen.getByRole('button', { name: 'メモリ' }).click()
    await expect(await screen.findByText('Workspace のメモリ')).toBeVisible()
    await expect(screen.getByText('このルーム')).toBeVisible()
    await expect(screen.getByText('共有: global')).toBeVisible()
    await expect(screen.getByText('この比較では企業向け専用製品を除外する。')).toBeVisible()
    expect(screen.getAllByText(/オペレーターの発言/).length).toBeGreaterThan(0)
    expect(screen.queryByText(/#\d/)).toBeNull()
    await expect(screen.getByText('出典・research とのDM')).toBeVisible()
    const dmCard = screen.getByText('レポートは箇条書きで簡潔に書く。').parentElement
    if (dmCard === null) throw new Error('Missing DM memory card')
    await userEvent.click(within(dmCard).getByRole('button', { name: '出典を開く' }))
    await expect(await screen.findByText('research とのDM')).toBeVisible()
    await expect(screen.getByText('「企業向け専用製品は対象外です。」')).toBeVisible()
    const memoryDialog = within(screen.getByRole('dialog', { name: 'Workspace のメモリ' }))
    await userEvent.click(within(dmCard).getByRole('button', { name: '編集' }))
    const memoryContent = memoryDialog.getByLabelText('メモリの内容')
    await fireEvent.input(memoryContent, { target: { value: `${'あ'.repeat(2_000)}    ` } })
    await expect(memoryDialog.getByRole('button', { name: '保存' })).toBeEnabled()
    await fireEvent.input(memoryContent, { target: { value: 'あ'.repeat(2_001) } })
    await expect(memoryDialog.getByText(/2,000文字以内/)).toBeVisible()
    await expect(memoryDialog.getByRole('button', { name: '保存' })).toBeDisabled()
    await userEvent.click(memoryDialog.getByRole('button', { name: 'キャンセル' }))
    await userEvent.click(memoryDialog.getByLabelText('閉じる'))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Workspace のメモリ' })).toBeNull(),
    )
    await userEvent.click(screen.getByRole('button', { name: 'メモリ' }))
    await expect(await screen.findByText('Workspace のメモリ')).toBeVisible()
    await waitFor(() => expect(screen.queryByRole('button', { name: '出典を閉じる' })).toBeNull())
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
  name="Send retry after one recipient paused"
  asChild
  parameters={{
    docs: {
      description: {
        story: 'A lost response repeats the same request even if one of its recipients paused.',
      },
    },
  }}
  play={async ({ canvas }) => {
    const send = mocked(sendWorkspaceMessage)
    send.mockClear()
    send.mockRejectedValueOnce(new Error('Failed to fetch'))
    send.mockRejectedValueOnce(new Error('Failed to fetch'))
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
  <div class="h-dvh">
    <WorkspaceRoom {workspaceId} room={pausedRecipientRoom} agents={storyAgents} />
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
