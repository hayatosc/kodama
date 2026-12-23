<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, screen, userEvent, waitFor } from 'storybook/test'
  import { memories } from '#testing/workspace.js'
  import AgentMemories from './AgentMemories.svelte'
  const forget = fn(async () => {})
  const more = fn()
  const { Story } = defineMeta({
    title: 'Kodama/AgentMemories',
    component: AgentMemories,
    args: { memories },
  })
</script>

<Story
  name="Memory search"
  args={{ moreMemories: true }}
  play={async ({ canvas }) => {
    const search = canvas.getByLabelText('記憶を検索')
    await userEvent.type(search, '見つからないキーワード')
    await expect(canvas.getByRole('status')).toHaveTextContent('一致するものがありません')
    await userEvent.click(canvas.getByRole('button', { name: '検索をクリア' }))
    await expect(search).toHaveFocus()
    await expect(canvas.getAllByRole('listitem')).toHaveLength(memories.length)
  }}
/>
<Story
  name="Delete and load more"
  args={{ onforget: forget, onmore: more, moreMemories: true }}
  play={async ({ canvas }) => {
    forget.mockClear()
    const [first] = canvas.getAllByRole('button', { name: 'この記憶を削除' })
    if (!first) throw new Error('Missing delete button')
    await userEvent.click(first)
    await userEvent.click(await screen.findByRole('button', { name: 'キャンセル' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await expect(forget).not.toHaveBeenCalled()
    await userEvent.click(first)
    await userEvent.click(await screen.findByRole('button', { name: '削除' }))
    await waitFor(() => expect(forget).toHaveBeenCalledWith(memories[0]?.memoryId))
    await userEvent.click(canvas.getByRole('button', { name: 'さらに読み込む' }))
    await expect(more).toHaveBeenCalled()
  }}
/>
<Story
  name="Empty"
  args={{ memories: [] }}
  play={async ({ canvas }) => {
    await expect(canvas.getByRole('status')).toHaveTextContent('まだ何も覚えていません')
    await expect(canvas.queryByRole('searchbox')).toBeNull()
  }}
/>
