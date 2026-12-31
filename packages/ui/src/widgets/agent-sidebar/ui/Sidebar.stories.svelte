<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { DEDICATED_IDENTITY } from '#entities/agent/index.js'
  import { agentRows } from '#testing/settings.js'
  import { account, agents, ids, mainAgentId, now } from '#testing/workspace.js'
  import Sidebar from './Sidebar.svelte'

  const { Story } = defineMeta({
    title: 'Kodama/Sidebar',
    component: Sidebar,
    tags: ['autodocs'],
    args: { agents, mainAgentId, currentAgentId: mainAgentId, account, now },
    parameters: {
      layout: 'fullscreen',
      docs: {
        description: {
          component:
            'The agent list in the left pane, 280px wide, built from the registry rows `AgentService.listAgents` returns. The main agent designated by the registry (`mainAgentId`) sits in the slot at the top with a 56px avatar, its state, and what it is doing now; without one, it is a plain row. The other working agents follow with a 36px avatar, the latest event, and at the right their unread notifications or how long ago it was; pinned agents come first, then running ones, then the most recent. Dedicated preset agents appear in the same list with gray avatars. Rows show the display name and choose the agent by its ID; the one on screen is marked as current. Search and create sit inline beside the section heading, the account at the bottom.',
        },
      },
    },
  })
</script>

<script lang="ts">
  import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

  let current = $state<string>(mainAgentId)
  const onchanged = fn(async () => {})
  const onselect = fn((agentId: string) => (current = agentId))
  const ontoggleworkspacepin = fn(() => {})
  const onselectworkspace = fn(() => {})
  const oncreateworkspace = fn(() => {})
  const workspaces = [
    {
      workspaceId: '019abf00-0000-7000-8000-000000000010',
      name: '研究メンバー',
      status: 'active' as const,
      unread: 2,
      working: false,
      updatedAt: new Date().toISOString(),
      pinned: false,
      awaitingReply: true,
      members: [
        {
          agentId: 'a1',
          displayName: 'research',
          status: 'active' as const,
          participation: 'normal' as const,
        },
        {
          agentId: 'a2',
          displayName: 'reviewer',
          status: 'active' as const,
          participation: 'normal' as const,
        },
      ],
    },
  ]
</script>

<Story
  name="Pending replies and unread conversations"
  asChild
  play={async ({ canvas }) => {
    const waiting = within(canvas.getByRole('region', { name: '確認待ち' }))
    const unread = within(canvas.getByRole('region', { name: '未読' }))
    await expect(waiting.getByText('scheduler')).toBeVisible()
    await expect(unread.getByText('research')).toBeVisible()
    await expect(canvas.getByRole('region', { name: 'その他' })).toBeVisible()
    expect(canvas.queryByRole('group', { name: 'エージェントの絞り込み' })).toBeNull()
    await userEvent.click(canvas.getByRole('button', { name: '検索' }))
    await userEvent.type(canvas.getByRole('searchbox'), '論文')
    await expect(canvas.getByText('research')).toBeVisible()
    expect(canvas.queryByText('scheduler')).toBeNull()
  }}
>
  <div class="h-dvh">
    <Sidebar
      agents={agents.map((agent) => ({ ...agent, awaitingReply: agent.agentId === ids.scheduler }))}
      {mainAgentId}
      {account}
      {onselect}
      {now}
    />
  </div>
</Story>

<Story name="Default" asChild>
  <div class="h-dvh">
    <Sidebar {agents} {mainAgentId} currentAgentId={current} {account} {onselect} {now} />
  </div>
</Story>

<Story
  name="Agent management"
  asChild
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvas.getByRole('heading', { name: 'エージェント' })).toBeVisible()
    expect(canvas.queryByRole('heading', { name: 'システム' })).toBeNull()
    await expect(canvas.getByRole('button', { name: /メモ鳥.*会話から覚える/ })).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'メモ鳥 の操作' })).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Kodama の操作' })).toBeVisible()
  }}
>
  <div class="h-dvh">
    <Sidebar
      {agents}
      {mainAgentId}
      currentAgentId={current}
      {account}
      summaries={agentRows}
      {onchanged}
      {onselect}
      {now}
    />
  </div>
</Story>

<Story
  name="Agent actions from the ellipsis"
  tags={['!dev', '!autodocs']}
  asChild
  parameters={{
    docs: {
      description: {
        story:
          'The ellipsis opens the agent management menu; pressing it again closes the menu and keeps focus on the trigger.',
      },
    },
  }}
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const trigger = canvas.getByRole('button', { name: 'Kodama の操作' })
    await userEvent.click(trigger)
    const menu = await canvas.findByRole('menu', { name: 'Kodama の操作' })
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(menu.contains(document.activeElement)).toBe(true)
    await userEvent.click(trigger)
    await waitFor(() => expect(canvas.queryByRole('menu')).not.toBeInTheDocument())
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(trigger).toHaveFocus()
  }}
>
  <div class="h-dvh">
    <Sidebar
      {agents}
      {mainAgentId}
      currentAgentId={current}
      {account}
      summaries={agentRows}
      {onchanged}
      {onselect}
      {now}
    />
  </div>
</Story>

<Story
  name="Search results"
  asChild
  play={async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: '検索' }))
    await userEvent.type(await canvas.findByRole('searchbox', { name: '検索' }), 'research')
  }}
>
  <div class="h-dvh">
    <Sidebar {agents} {mainAgentId} currentAgentId={current} {account} {onselect} {now} />
  </div>
</Story>

<Story
  name="Search and create agents"
  tags={['!dev', '!autodocs']}
  asChild
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    onchanged.mockClear()
    onselect.mockClear()
    await userEvent.click(canvas.getByRole('button', { name: '検索' }))
    const search = await canvas.findByRole('searchbox', { name: '検索' })
    await userEvent.type(search, 'research')
    await waitFor(() => expect(canvas.queryAllByText('research').length).toBeGreaterThan(0))
    expect(canvas.queryByText('Kodama')).toBeNull()
    await userEvent.clear(search)
    await userEvent.type(search, 'no such agent')
    await expect(canvas.findByRole('status')).resolves.toHaveTextContent(
      '一致するエージェントやワークスペースはありません。',
    )
    await userEvent.click(canvas.getByRole('button', { name: '検索をクリア' }))
    await waitFor(() => expect(canvas.queryAllByText('Kodama').length).toBeGreaterThan(0))
    await userEvent.click(canvas.getByRole('button', { name: '新しいエージェントを作成' }))
    await userEvent.click(
      await canvas.findByText('名前を付けて作成', { selector: '[data-slot="dropdown-menu-item"]' }),
    )
    const dialog = await canvas.findByRole('dialog')
    await expect(within(dialog).getByRole('button', { name: '作成' })).toBeDisabled()
    await userEvent.type(within(dialog).getByLabelText('名前'), 'Notes')
    await expect(within(dialog).getAllByRole('textbox')).toHaveLength(1)
    expect(dialog.scrollHeight).toBe(dialog.clientHeight)
    await userEvent.click(within(dialog).getByRole('button', { name: '作成' }))
    await waitFor(() => expect(onchanged).toHaveBeenCalledOnce())
    await waitFor(() => expect(onselect).toHaveBeenCalledOnce())
    await waitFor(() => expect(canvas.queryByRole('dialog')).toBeNull())
  }}
>
  <div class="h-dvh">
    <Sidebar
      {agents}
      {mainAgentId}
      currentAgentId={current}
      {account}
      summaries={agentRows}
      {onchanged}
      {onselect}
      {now}
    />
  </div>
</Story>

<Story
  name="Adopt preset from sidebar"
  tags={['!dev', '!autodocs']}
  asChild
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const body = within(document.body)
    onchanged.mockClear()
    onselect.mockClear()
    await userEvent.click(canvas.getByRole('button', { name: '新しいエージェントを作成' }))
    await userEvent.click(
      await body.findByText('プリセットから作成', { selector: '[data-slot="dropdown-menu-item"]' }),
    )
    await expect(body.getByRole('heading', { name: 'プリセットから作成' })).toBeVisible()
    await userEvent.click(body.getByRole('button', { name: 'お迎えする' }))
    await waitFor(() => expect(onchanged).toHaveBeenCalledOnce())
    await waitFor(() => expect(onselect).toHaveBeenCalledOnce())
  }}
>
  <div class="h-dvh">
    <Sidebar
      {agents}
      {mainAgentId}
      currentAgentId={current}
      {account}
      summaries={agentRows}
      {onchanged}
      {onselect}
      {now}
    />
  </div>
</Story>

<Story
  name="Search with a Japanese keyboard"
  tags={['!dev', '!autodocs']}
  asChild
  play={async ({ canvas }) => {
    onselect.mockClear()
    await userEvent.click(canvas.getByRole('button', { name: '検索' }))
    const search = canvas.getByRole('searchbox')
    await userEvent.type(search, 'ＲＥＳＥＡＲＣＨ')
    await expect(canvas.getByRole('button', { name: /^research/ })).toBeVisible()
    search.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }),
    )
    expect(onselect).not.toHaveBeenCalled()
    await userEvent.keyboard('{Enter}')
    await expect(onselect).toHaveBeenCalledWith(ids.research)
    await expect(canvas.queryByRole('searchbox')).toBeNull()
  }}
>
  <div class="h-dvh">
    <Sidebar {agents} {mainAgentId} currentAgentId={current} {account} {onselect} {now} />
  </div>
</Story>

<Story
  name="Switch agents from the keyboard"
  asChild
  play={async ({ canvas }) => {
    onselect.mockClear()
    await userEvent.keyboard('{Control>}k{/Control}')
    const search = await canvas.findByRole('searchbox')
    await waitFor(() => expect(search).toHaveFocus())
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}{ArrowUp}')
    await expect(search).toHaveFocus()
    await userEvent.type(search, 'e')
    const first = canvas.getAllByRole('listitem')[0]?.querySelector('[data-agent-id]')
    await userEvent.keyboard('{Enter}')
    await expect(onselect).toHaveBeenCalledExactlyOnceWith(first?.getAttribute('data-agent-id'))
  }}
>
  <div class="h-dvh">
    <Sidebar {agents} {mainAgentId} currentAgentId={current} {account} {onselect} {now} />
  </div>
</Story>

<Story
  name="Escape closes inline search"
  tags={['!dev', '!autodocs']}
  asChild
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: '検索' }))
    const search = await canvas.findByRole('searchbox', { name: '検索' })
    await userEvent.type(search, 'メモ鳥')
    await waitFor(() => expect(canvas.queryByText('Kodama')).toBeNull())
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(canvas.queryByRole('searchbox', { name: '検索' })).toBeNull())
    await expect(canvas.getByRole('button', { name: /^メイン Kodama/ })).toBeVisible()
  }}
>
  <div class="h-dvh">
    <Sidebar {agents} {mainAgentId} currentAgentId={current} {account} {onselect} {now} />
  </div>
</Story>

<Story
  name="Mobile"
  asChild
  parameters={{
    docs: {
      description: {
        story: 'On a phone, the list fills the screen under a large Kodama heading.',
      },
    },
  }}
>
  <div class="h-dvh safe-frame">
    <Sidebar
      {agents}
      {mainAgentId}
      currentAgentId={current}
      {account}
      {onselect}
      mobile
      onsettings={fn()}
      onclose={fn()}
      {now}
      summaries={agentRows}
      {onchanged}
    />
  </div>
</Story>

<Story
  name="Large list with similar names"
  asChild
  play={async ({ canvas, canvasElement }) => {
    const list = canvasElement.querySelector<HTMLElement>('[data-slot="agent-list"]')
    if (!list) throw new Error('Missing list')
    const rows = () => list.querySelectorAll<HTMLElement>('[data-agent-id]')
    expect(rows()).toHaveLength(31)
    expect(canvas.getByRole('region', { name: '確認待ち' })).toHaveTextContent('大阪')
    await userEvent.click(canvas.getByRole('button', { name: 'さらに30件を表示' }))
    await waitFor(() => expect(rows()).toHaveLength(61))
    await expect(rows()[31]).toHaveFocus()
    list.scrollTop = 320
    list.dispatchEvent(new Event('scroll'))
    await userEvent.click(canvas.getByRole('button', { name: '検索' }))
    await userEvent.type(canvas.getByRole('searchbox'), '大阪')
    await waitFor(() => expect(rows()).toHaveLength(1))
    await expect(canvas.getByText('海外事業部・週次売上レポート自動配信担当（大阪）')).toBeVisible()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(list.scrollTop).toBe(320))
  }}
>
  <div class="h-96">
    <Sidebar
      agents={Array.from({ length: 1000 }, (_, i) => ({
        kind: 'working',
        status: 'live',
        avatar: { ...DEDICATED_IDENTITY, color: 'violet', pose: 'idle' },
        latest: '集計中',
        latestAt: now.toISOString(),
        agentId: '019abf00-0000-7000-8000-' + String(i).padStart(12, '0'),
        displayName:
          i === 999
            ? '海外事業部・週次売上レポート自動配信担当（大阪）'
            : i === 0
              ? '海外事業部・週次売上レポート自動配信担当（東京）'
              : '集計担当 ' + i,
        unread: 0,
        awaitingReply: i === 999,
      }))}
      {account}
      {onselect}
      {now}
    />
  </div>
</Story>

<Story
  name="Workspace creation supersedes pending agent selection"
  asChild
  play={async ({ canvas }) => {
    const refresh = Promise.withResolvers<void>()
    onchanged.mockClear().mockReturnValueOnce(refresh.promise)
    onselect.mockClear()
    oncreateworkspace.mockClear()
    await userEvent.click(canvas.getByRole('button', { name: '新しいエージェントを作成' }))
    await userEvent.click(
      await canvas.findByText('名前を付けて作成', { selector: '[data-slot="dropdown-menu-item"]' }),
    )
    const dialog = within(await canvas.findByRole('dialog'))
    await userEvent.type(dialog.getByLabelText('名前'), 'Notes')
    await userEvent.click(dialog.getByRole('button', { name: '作成' }))
    await waitFor(() => expect(onchanged).toHaveBeenCalledOnce())
    await waitFor(() => expect(canvas.queryByRole('dialog')).toBeNull())
    await userEvent.click(canvas.getByRole('button', { name: 'ワークスペースを作成' }))
    await expect(oncreateworkspace).toHaveBeenCalledOnce()
    refresh.resolve()
    await refresh.promise
    await expect(onselect).not.toHaveBeenCalled()
  }}
>
  <div class="h-dvh">
    <Sidebar {agents} {mainAgentId} {account} {onchanged} {onselect} {oncreateworkspace} {now} />
  </div>
</Story>

<Story
  name="Pinned workspaces"
  asChild
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvas.getByRole('heading', { name: 'ワークスペース' })).toBeVisible()
    await expect(
      canvas.getByRole('button', { name: /研究メンバー.*research、reviewer/ }),
    ).toBeVisible()
    const pin = canvas.getByRole('button', { name: 'ワークスペースをピン留め' })
    await expect(pin).toHaveAttribute('aria-pressed', 'false')
    await userEvent.click(pin)
    expect(ontoggleworkspacepin).toHaveBeenCalledWith('019abf00-0000-7000-8000-000000000010')
  }}
>
  <div class="h-dvh">
    <Sidebar
      {agents}
      {mainAgentId}
      currentAgentId={current}
      {account}
      {workspaces}
      {ontoggleworkspacepin}
      {onselect}
      {onselectworkspace}
      {oncreateworkspace}
      {now}
    />
  </div>
</Story>
