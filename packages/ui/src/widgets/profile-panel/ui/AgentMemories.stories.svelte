<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, userEvent } from 'storybook/test'
  import { memories } from '#testing/workspace.js'
  import AgentMemories from './AgentMemories.svelte'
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
  name="Empty"
  args={{ memories: [] }}
  play={async ({ canvas }) => {
    await expect(canvas.getByRole('status')).toHaveTextContent('まだ何も覚えていません')
    await expect(canvas.queryByRole('searchbox')).toBeNull()
  }}
/>
