<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, userEvent, within } from 'storybook/test'
  import { onDestroy } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import { createWorkspaceRoomState } from '#entities/workspace/index.js'
  import { agentRows } from '#testing/settings.js'
  import {
    archiveWorkspace,
    changeWorkspaceMembers,
    restoreWorkspace,
    sendWorkspaceMessage,
    updateWorkspace,
    workspaceRoomRemote,
  } from '#testing/workspace-remote.js'
  import { account, agents, ids, mainAgentId, now, viewports } from '#testing/workspace.js'
  import { Sidebar } from '#widgets/agent-sidebar/index.js'
  import WorkspaceCreateDialog from '../../workspace/ui/WorkspaceCreateDialog.svelte'
  import WorkspaceRoom from '../../workspace/ui/WorkspacePage.svelte'
  import type { WorkspaceView } from '@kodama/agents/protocol'

  const { Story } = defineMeta({
    title: 'Screens/Workspace',
    parameters: { layout: 'fullscreen', viewport: { options: viewports } },
  })

  const workspaceId = '019abf00-0000-7000-8000-000000000010'
  const workspace: WorkspaceView = {
    workspaceId,
    name: '勉強会の準備',
    instructions: '初めて参加する人にもわかる言葉で説明する。',
    status: 'active',
    members: [
      { agentId: ids.research, displayName: 'research', status: 'active', participation: 'normal' },
      { agentId: ids.kodama, displayName: 'Kodama', status: 'active', participation: 'normal' },
    ],
    revision: 1,
    lastMessageSeq: 3,
    unreadCount: 0,
    working: false,
    createdAt: now.getTime() - 3600000,
    updatedAt: now.getTime(),
  }
</script>

<script lang="ts">
  const phone = new MediaQuery('(width < 64rem)', false)
  let showList = $state(false)
  let pinned = $state(false)
  let createOpen = $state(false)
  const room = createWorkspaceRoomState(workspaceRoomRemote)
  room.select(workspaceId)
  room.applyEvent({
    type: 'snapshot',
    workspaceId,
    workspace,
    messages: [
      {
        seq: 1,
        messageId: 'm1',
        requestId: 'r1',
        actor: { kind: 'operator' },
        content:
          '来週の勉強会で、同じ通知を二度送らない仕組みを説明したい。具体例とデモの流れを考えて。',
        mentions: [],
        createdAt: now.getTime() - 120000,
      },
      {
        seq: 2,
        messageId: 'm2',
        requestId: 'r2',
        actor: { kind: 'agent', agentId: ids.research, displayName: 'research' },
        content:
          '注文の確認メールを例にしましょう。送信は成功したのに応答が届かず、再試行で同じメールがもう一通届くケースです。',
        mentions: [],
        replyToMessageId: 'm1',
        createdAt: now.getTime() - 60000,
      },
      {
        seq: 3,
        messageId: 'm3',
        requestId: 'r3',
        actor: { kind: 'agent', agentId: ids.kodama, displayName: 'Kodama' },
        content:
          'その例で、受信箱を見ながら比較しましょう。\n\n1. 応答を途中で切り、再試行でメールが2通届く様子を見せる。\n2. 注文番号を重複判定に使って同じ操作を繰り返す。\n3. 今度は1通だけ届くことを確認する。',
        mentions: [],
        replyToMessageId: 'm2',
        createdAt: now.getTime(),
      },
    ],
    turns: [],
    readPosition: 3,
  })

  const current = $derived(room.workspace ?? workspace)
  const revise = (changes: Partial<WorkspaceView>) => ({
    ...current,
    ...changes,
    revision: current.revision + 1,
  })
  sendWorkspaceMessage.mockImplementation(
    async ({ requestId, content, mentions = [], everyone, replyToMessageId }) => ({
      message: {
        seq: current.lastMessageSeq + 1,
        messageId: crypto.randomUUID(),
        requestId,
        actor: { kind: 'operator' },
        content,
        mentions,
        ...(everyone ? { everyone } : {}),
        ...(replyToMessageId ? { replyToMessageId } : {}),
        createdAt: Date.now(),
      },
      turns: [],
      needsMemberSelection: false,
      routing: false,
    }),
  )
  updateWorkspace.mockImplementation(
    async ({ name = current.name, instructions = current.instructions }) =>
      revise({ name, instructions }),
  )
  changeWorkspaceMembers.mockImplementation(async ({ memberIds }) =>
    revise({
      members: workspace.members
        .filter((member) => memberIds.includes(member.agentId))
        .map(
          (member) =>
            current.members.find((existing) => existing.agentId === member.agentId) ?? member,
        ),
    }),
  )
  archiveWorkspace.mockImplementation(async () => ({ ...revise({}), status: 'archived' }))
  restoreWorkspace.mockImplementation(async () => revise({ status: 'active' }))
  onDestroy(() => {
    for (const mock of [
      sendWorkspaceMessage,
      updateWorkspace,
      changeWorkspaceMembers,
      archiveWorkspace,
      restoreWorkspace,
    ])
      mock.mockReset()
  })
</script>

{#snippet screen()}
  <div class="flex h-dvh w-full overflow-hidden bg-background">
    {#if !phone.current || showList}
      <div class={phone.current ? 'w-full' : 'flex shrink-0'}>
        <Sidebar
          {agents}
          {mainAgentId}
          {account}
          {now}
          currentWorkspaceId={workspaceId}
          mobile={phone.current}
          class={phone.current ? 'h-full w-full' : 'h-full'}
          workspaces={[
            {
              ...current,
              unread: current.unreadCount,
              updatedAt: new Date(current.updatedAt).toISOString(),
              pinned,
            },
          ]}
          onselectworkspace={() => (showList = false)}
          ontoggleworkspacepin={() => (pinned = !pinned)}
          oncreateworkspace={() => (createOpen = true)}
        />
      </div>
    {/if}
    {#if !phone.current || !showList}
      <WorkspaceRoom
        {workspaceId}
        {room}
        agents={agentRows}
        {mainAgentId}
        onback={() => (showList = true)}
      />
    {/if}
  </div>
  <WorkspaceCreateDialog bind:open={createOpen} agents={agentRows} />
{/snippet}

<Story
  name="Default"
  asChild
  play={async ({ canvas }) => {
    await expect(canvas.getByRole('heading', { name: workspace.name })).toBeVisible()
    await expect(canvas.getByText(/受信箱を見ながら/)).toBeVisible()
  }}
>
  {@render screen()}
</Story>

<Story
  name="Send messages"
  tags={['!dev', '!autodocs']}
  asChild
  play={async ({ canvas }) => {
    const composer = canvas.getByRole('textbox', { name: 'メッセージ' })
    for (const text of ['デモをお願いします', '持ち時間は5分です']) {
      await userEvent.type(composer, `${text}{Enter}`)
      await canvas.findByText(text, { selector: '[data-role="user"]' })
    }
    await expect(
      canvas.getByText(/来週の勉強会で/, { selector: '[data-role="user"]' }),
    ).toBeVisible()
    await expect(
      canvas.getByText('デモをお願いします', { selector: '[data-role="user"]' }),
    ).toBeVisible()
  }}
>
  {@render screen()}
</Story>

<Story name="Desktop" asChild globals={{ viewport: { value: 'desktop', isRotated: false } }}>
  {@render screen()}
</Story>

<Story name="Tablet" asChild globals={{ viewport: { value: 'tablet', isRotated: false } }}>
  {@render screen()}
</Story>

<Story
  name="Phone conversation"
  asChild
  globals={{ viewport: { value: 'phone', isRotated: false } }}
>
  {@render screen()}
</Story>

<Story
  name="Phone details"
  asChild
  globals={{ viewport: { value: 'phone', isRotated: false } }}
  play={async ({ canvas }) => {
    const details = canvas.queryByRole('button', { name: 'メンバーと詳細' })
    if (details) await userEvent.click(details)
    await expect(await within(document.body).findByRole('tab', { name: '作業' })).toBeVisible()
  }}
>
  {@render screen()}
</Story>
