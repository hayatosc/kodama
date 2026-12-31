<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent } from 'storybook/test'
  import WaitingRooms from './WaitingRooms.svelte'
  import type { WorkspaceSummary } from '@kodama/agents/protocol'

  const select = fn()

  function room(index: number, name: string, working: boolean, unreadCount: number) {
    return {
      workspaceId: `019abf00-0000-7000-8000-00000000002${index}`,
      name,
      status: 'active',
      members: [],
      revision: 1,
      lastMessageSeq: unreadCount,
      unreadCount,
      working,
      createdAt: 1,
      updatedAt: 1,
    } satisfies WorkspaceSummary
  }

  const { Story } = defineMeta({
    title: 'Kodama/WaitingRooms',
    component: WaitingRooms,
    args: {
      rooms: [
        room(1, '勉強会の準備', true, 0),
        room(2, '第三四半期の売上報告と来月の出張手配をまとめて進めるための部屋', true, 128),
        room(3, 'northwind-industries-holdings-quarterly-review', false, 2),
      ],
      blocked: ['019abf00-0000-7000-8000-000000000023'],
      onselect: select,
    },
  })
</script>

<Story
  name="Default"
  play={async ({ canvas }) => {
    select.mockClear()
    await userEvent.click(
      canvas.getByRole('button', { name: /ワークスペース：確認待ち 1\s返信中 2\s未読 130/ }),
    )
    const link = await canvas.findByRole('link', { name: /勉強会の準備\s*返信中/ })
    await expect(link).toBeVisible()
    await expect(canvas.getAllByRole('link')[0]).toHaveTextContent('確認待ち')
    await userEvent.click(link)
    await expect(select).toHaveBeenCalledWith('019abf00-0000-7000-8000-000000000021')
  }}
/>

<Story
  name="Nothing waiting"
  args={{ rooms: [] }}
  play={async ({ canvas }) => {
    await expect(canvas.queryByRole('button')).toBeNull()
  }}
/>
