<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import { fn } from 'storybook/test'
  import { agentRows } from '#testing/settings.js'
  import AgentMenu from './AgentMenu.svelte'

  const { Story } = defineMeta({
    title: 'Kodama/AgentMenu',
    component: AgentMenu,
    tags: ['autodocs'],
    parameters: {
      docs: {
        description: {
          component:
            'The management menu for a working agent, opened from the row ellipsis or a context click. It keeps the same lifecycle rules as the Settings agent list: the last working agent cannot be deleted, destructive and state-changing moves ask for confirmation, and renaming edits the display name and slug in place.',
        },
      },
    },
  })
</script>

<script lang="ts">
  import { expect, userEvent, waitFor, within } from 'storybook/test'
  const [agent] = agentRows
  if (!agent) throw new Error('Missing agent fixture')
  const menuAgentId = agent.agentId

  let menu = $state<{ agentId: string; x: number; y: number } | null>(null)
  const onclose = fn(() => {
    menu = null
  })
  const onchanged = fn(async () => {})
  const onsettings = fn()

  function openMenu(event: MouseEvent): void {
    if (!(event.currentTarget instanceof HTMLElement)) return
    const rect = event.currentTarget.getBoundingClientRect()
    menu = { agentId: menuAgentId, x: rect.left, y: rect.bottom + 4 }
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
    <button
      id="menu-trigger"
      type="button"
      class="rounded-lg border px-3 py-2 text-sm"
      onclick={openMenu}
    >
      操作を開く
    </button>
    <AgentMenu {menu} agents={agentRows} {onclose} {onchanged} triggerId="menu-trigger" />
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
