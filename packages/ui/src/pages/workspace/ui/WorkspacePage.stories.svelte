<script module lang="ts">
  import { page } from '$app/state'
  import { defineMeta } from '@storybook/sveltekit'
  import { error } from '@sveltejs/kit'
  import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test'
  import { createWorkspaceRoomState } from '#entities/workspace/index.js'
  import {
    changeWorkspaceMembers,
    sendWorkspaceMessage,
    setWorkspaceMemberParticipation,
    updateWorkspace,
    workspaceRoomRemote,
  } from '#testing/workspace-remote.js'
  import WorkspacePage from './WorkspacePage.svelte'

  let pendingHistory = Promise.withResolvers<void>()

  const { Story } = defineMeta({
    title: 'Kodama/WorkspacePage',
    component: WorkspacePage,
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
    const room = createWorkspaceRoomState(workspaceRoomRemote)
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
    const room = createWorkspaceRoomState(workspaceRoomRemote)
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
  const competingRoom = roomFor('active')
  const replacementRoom = roomFor('active')
  const editRoom = roomFor('active')
  const archivedRoom = roomFor('archived')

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
  <div class="h-dvh">
    <WorkspacePage {workspaceId} room={activeRoom} agents={storyAgents} />
  </div>
{/snippet}

<Story name="Default" template={room} />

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
    <WorkspacePage {workspaceId} room={retryRoom} agents={storyAgents} />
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
    <WorkspacePage {workspaceId} room={returningRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="Archived"
  asChild
  play={async ({ canvas }) => {
    await canvas.findByText('アーカイブ済みのため新しいメッセージは送れません。')
    await expect(canvas.queryByRole('button', { name: 'ワークスペースを編集' })).toBeNull()
    for (const button of canvas.getAllByRole('button', { name: 'このメッセージに返信' })) {
      await expect(button).toBeDisabled()
    }
  }}
>
  <div class="h-dvh">
    <WorkspacePage {workspaceId} room={archivedRoom} agents={storyAgents} />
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
    <WorkspacePage {workspaceId} room={activeRoom} agents={storyAgents} />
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
  }}
>
  <div class="h-dvh">
    <WorkspacePage {workspaceId} room={participation} agents={storyAgents} />
  </div>
</Story>

<Story name="Reply in progress" asChild>
  <div class="h-dvh">
    <WorkspacePage {workspaceId} room={composing} agents={storyAgents} />
  </div>
</Story>

<Story name="Declined and stopped replies" asChild>
  <div class="h-dvh">
    <WorkspacePage {workspaceId} room={declined} agents={storyAgents} />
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
  <div class="h-dvh">
    <WorkspacePage {workspaceId} room={limit} agents={limitAgents} />
  </div>
</Story>

<Story
  name="Workspace memory"
  template={room}
  play={async () => {
    const body = await showTab('設定')
    await userEvent.click(await body.findByRole('button', { name: 'メモリ' }))
    await body.findByRole('dialog', { name: 'ワークスペースのメモリ' })
  }}
/>

<Story
  name="MemoryPanel"
  tags={['!dev', '!autodocs']}
  asChild
  play={async ({ canvas }) => {
    const details = canvas.queryByRole('button', { name: 'メンバーと詳細' })
    if (details) await userEvent.click(details)
    const screen = within(document.body)
    await userEvent.click(await screen.findByRole('tab', { name: '設定' }))
    await userEvent.click(await screen.findByRole('button', { name: 'メモリ' }))
    await expect(await screen.findByText('ワークスペースのメモリ')).toBeVisible()
    await expect(screen.getByText('このワークスペース')).toBeVisible()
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
    const memoryDialog = within(screen.getByRole('dialog', { name: 'ワークスペースのメモリ' }))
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
      expect(screen.queryByRole('dialog', { name: 'ワークスペースのメモリ' })).toBeNull(),
    )
    await userEvent.click(screen.getByRole('button', { name: 'メモリ' }))
    await expect(await screen.findByText('ワークスペースのメモリ')).toBeVisible()
    await waitFor(() => expect(screen.queryByRole('button', { name: '出典を閉じる' })).toBeNull())
  }}
>
  <div class="h-dvh">
    <WorkspacePage {workspaceId} room={activeRoom} agents={[]} />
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
  <div class="h-dvh">
    <WorkspacePage {workspaceId} room={lostRecipientRoom} agents={storyAgents} />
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
  <div class="h-dvh">
    <WorkspacePage {workspaceId} room={uncertainRoom} agents={storyAgents} />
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
  <div class="h-dvh">
    <WorkspacePage {workspaceId} room={pickerRoom} agents={storyAgents} />
  </div>
</Story>

<Story
  name="A newer send owns the pending request"
  tags={['!dev', '!autodocs']}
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
  <div class="h-dvh">
    <WorkspacePage
      {workspaceId}
      room={competingRoom}
      agents={storyAgents}
      refreshAgents={async () => {
        competingRoom.setPendingSend(workspaceId, {
          content: '確認',
          requestId: 'newer',
          everyone: false,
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
  tags={['!dev', '!autodocs']}
  asChild
  play={async ({ canvas }) => {
    changeWorkspaceMembers.mockClear()
    replacePausedMember(researchId)
    await userEvent.click(await canvas.findByRole('button', { name: 'メンバーと詳細' }))
    const body = within(document.body)
    await userEvent.click(await body.findByRole('button', { name: 'reviewer に置き換える' }))
    await expect(replacementRoom.workspace?.members[0]?.agentId).toBe('another')
    await expect(changeWorkspaceMembers).not.toHaveBeenCalled()
  }}
>
  <div class="h-dvh">
    <WorkspacePage
      {workspaceId}
      room={replacementRoom}
      agents={storyAgents.slice(1)}
      refreshAgents={async () => {
        replacePausedMember('another')
        return storyAgents.slice(1)
      }}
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
  <div class="h-dvh">
    <WorkspacePage {workspaceId} room={pausedRecipientRoom} agents={storyAgents} />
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
  <div class="h-dvh">
    <WorkspacePage {workspaceId} room={editRoom} agents={storyAgents} />
  </div>
</Story>
