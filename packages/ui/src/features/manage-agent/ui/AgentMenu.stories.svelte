<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { fn } from 'storybook/test'
  import { moveAgent } from '#testing/settings-remote.js'
  import { agentRows } from '#testing/settings.js'
  import AgentMenu from './AgentMenu.svelte'
  import type { AgentMenuTarget } from './agent-menu.js'

  const { Story } = defineMeta({
    title: 'Kodama/AgentMenu',
    component: AgentMenu,
    tags: ['autodocs'],
    parameters: {
      docs: {
        description: {
          component:
            'The management menu for an agent, opened from the row ellipsis or a context click. Working agents keep the same lifecycle rules as the Settings agent list; dedicated preset agents expose settings and rename without pause, archive, or delete.',
        },
      },
    },
  })
</script>

<script lang="ts">
  import { expect, userEvent, waitFor, within } from 'storybook/test'
  const [agent] = agentRows
  const dedicatedAgent = agentRows.find((row) => row.kind === 'dedicated')
  if (!agent || !dedicatedAgent) throw new Error('Missing agent fixture')
  const menuAgentId = agent.agentId
  const dedicatedAgentId = dedicatedAgent.agentId

  let menu = $state<AgentMenuTarget | null>(null)
  const onclose = fn(() => {
    menu = null
  })
  const onchanged = fn(async () => {})
  const onsettings = fn()

  function openMenu(event: MouseEvent, agentId = menuAgentId): void {
    if (!(event.currentTarget instanceof HTMLElement)) return
    menu = { agentId, trigger: event.currentTarget }
  }
</script>

<Story
  name="Default"
  asChild
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: '操作を開く' }))
    const menu = await canvas.findByRole('menu', { name: `${agent.displayName} の操作` })
    await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true))
    await expect(within(menu).getByRole('menuitem', { name: '名前を変更' })).toBeInTheDocument()
    await expect(within(menu).getByRole('menuitem', { name: '一時停止' })).toBeInTheDocument()
    await userEvent.keyboard('{ArrowDown}')
    await expect(within(menu).getByRole('menuitem', { name: '一時停止' })).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(menu).not.toBeVisible())
    expect(onclose).toHaveBeenCalledOnce()
    await waitFor(() => expect(canvas.getByRole('button', { name: '操作を開く' })).toHaveFocus())
  }}
>
  <div class="flex h-64 items-start p-8">
    <button type="button" class="rounded-lg border px-3 py-2 text-sm" onclick={openMenu}>
      操作を開く
    </button>
    <AgentMenu {menu} agents={agentRows} {onclose} {onchanged} />
  </div>
</Story>

<Story
  name="Settings entry"
  asChild
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    onsettings.mockClear()
    onclose.mockClear()
    await userEvent.click(canvas.getByRole('button', { name: '操作を開く' }))
    const menu = await canvas.findByRole('menu', { name: `${agent.displayName} の操作` })
    const items = within(menu).getAllByRole('menuitem')
    expect(items[0]).toHaveTextContent('設定を開く')
    await userEvent.click(within(menu).getByRole('menuitem', { name: '設定を開く' }))
    await waitFor(() => expect(menu).not.toBeVisible())
    expect(onsettings).toHaveBeenCalledWith(menuAgentId)
    expect(onclose).toHaveBeenCalled()
  }}
>
  <div class="flex h-64 items-start p-8">
    <button type="button" class="rounded-lg border px-3 py-2 text-sm" onclick={openMenu}>
      操作を開く
    </button>
    <AgentMenu {menu} agents={agentRows} {onclose} {onchanged} {onsettings} />
  </div>
</Story>

<Story
  name="Delete confirmation"
  asChild
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: '操作を開く' }))
    const menu = await canvas.findByRole('menu', { name: `${agent.displayName} の操作` })
    await userEvent.click(within(menu).getByRole('menuitem', { name: '削除' }))
    const dialog = await canvas.findByRole('alertdialog')
    await expect(dialog).toHaveTextContent(`${agent.displayName} を削除しますか？`)
    await userEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }))
    await waitFor(() => expect(canvas.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(onchanged).not.toHaveBeenCalled()
  }}
>
  <div class="flex h-64 items-start p-8">
    <button type="button" class="rounded-lg border px-3 py-2 text-sm" onclick={openMenu}>
      操作を開く
    </button>
    <AgentMenu {menu} agents={agentRows} {onclose} {onchanged} />
  </div>
</Story>

<Story
  name="Idle agent pauses without asking"
  asChild
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    moveAgent.mockClear()
    const choose = async (action: string) => {
      await userEvent.click(canvas.getByRole('button', { name: '操作を開く' }))
      const menu = await canvas.findByRole('menu', { name: `${agent.displayName} の操作` })
      await userEvent.click(within(menu).getByRole('menuitem', { name: action }))
    }
    await choose('一時停止')
    await waitFor(() =>
      expect(moveAgent).toHaveBeenCalledWith({ agentId: menuAgentId, action: 'pause' }),
    )
    expect(canvas.queryByRole('alertdialog')).toBeNull()
    await choose('削除')
    await expect(await canvas.findByRole('alertdialog')).toHaveTextContent('削除しますか？')
    expect(moveAgent).toHaveBeenCalledOnce()
  }}
>
  <div class="flex h-64 items-start p-8">
    <button type="button" class="rounded-lg border px-3 py-2 text-sm" onclick={openMenu}>
      操作を開く
    </button>
    <AgentMenu {menu} agents={agentRows} losesNothing={() => true} {onclose} {onchanged} />
  </div>
</Story>

<Story
  name="Dedicated agent menu"
  asChild
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    onsettings.mockClear()
    await userEvent.click(canvas.getByRole('button', { name: 'メモ鳥の操作を開く' }))
    const menuEl = await canvas.findByRole('menu', {
      name: `${dedicatedAgent.displayName} の操作`,
    })
    await expect(within(menuEl).getByRole('menuitem', { name: '設定を開く' })).toBeInTheDocument()
    await expect(within(menuEl).getByRole('menuitem', { name: '名前を変更' })).toBeInTheDocument()
    expect(within(menuEl).queryByRole('menuitem', { name: '一時停止' })).toBeNull()
    expect(within(menuEl).queryByRole('menuitem', { name: 'アーカイブ' })).toBeNull()
    expect(within(menuEl).queryByRole('menuitem', { name: '削除' })).toBeNull()
    await userEvent.click(within(menuEl).getByRole('menuitem', { name: '名前を変更' }))
    const dialog = await within(document.body).findByRole('dialog')
    await expect(within(dialog).getByLabelText('名前')).toHaveValue(dedicatedAgent.displayName)
    await userEvent.keyboard('{Escape}')
  }}
>
  <div class="flex h-64 items-start p-8">
    <button
      type="button"
      class="rounded-lg border px-3 py-2 text-sm"
      onclick={(event) => openMenu(event, dedicatedAgentId)}
    >
      メモ鳥の操作を開く
    </button>
    <AgentMenu {menu} agents={agentRows} {onclose} {onchanged} {onsettings} />
  </div>
</Story>
