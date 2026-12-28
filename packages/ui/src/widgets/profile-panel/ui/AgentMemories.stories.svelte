<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, screen, userEvent, waitFor } from 'storybook/test'
  import { tick } from 'svelte'
  import { memories } from '#testing/workspace.js'
  import AgentMemories from './AgentMemories.svelte'
  const forget = fn(async () => {})
  const more = fn()
  const revise = fn(async () => true)
  let current = $state.raw(memories)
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
  name="Ask again right after cancelling"
  args={{ onforget: forget }}
  play={async ({ canvas }) => {
    const [first, second] = canvas.getAllByRole('button', { name: 'この記憶を削除' })
    if (!first || !second) throw new Error('Missing delete button')
    await userEvent.click(first)
    const cancel = await screen.findByRole('button', { name: 'キャンセル' })
    const dialog = screen.getByRole('alertdialog')
    const closed = new Promise((resolve) => {
      dialog.addEventListener('close', resolve, { once: true })
    })
    cancel.click()
    await tick()
    second.click()
    await closed
    await tick()
    await expect(screen.getByRole('alertdialog')).toHaveTextContent(memories[1]?.content ?? '')
    await userEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  }}
/>
<Story
  name="Correct a memory"
  args={{ onforget: forget, onrevise: revise }}
  play={async ({ canvas }) => {
    revise.mockClear()
    const target = memories[0]
    if (!target) throw new Error('Missing memory')
    const [pencil] = canvas.getAllByRole('button', { name: 'この記憶を編集' })
    if (!pencil) throw new Error('Missing edit button')
    await userEvent.click(pencil)
    const field = await canvas.findByRole('textbox', { name: '記憶の内容' })
    await waitFor(() => expect(field).toHaveFocus())
    await userEvent.type(field, ' 下書き{Escape}')
    await waitFor(() => expect(canvas.queryByRole('textbox', { name: '記憶の内容' })).toBeNull())
    await expect(revise).not.toHaveBeenCalled()
    await userEvent.click(canvas.getAllByRole('button', { name: 'この記憶を編集' })[0] ?? pencil)
    const again = await canvas.findByRole('textbox', { name: '記憶の内容' })
    await expect(again).toHaveValue(target.content)
    await userEvent.clear(again)
    await expect(canvas.getByRole('button', { name: '保存' })).toBeDisabled()
    await userEvent.paste('あ'.repeat(2_001))
    await expect(again).toHaveValue('あ'.repeat(2_001))
    await expect(canvas.getByText(/2,000文字以内にしてください（現在2,001文字）/)).toBeVisible()
    await expect(canvas.getByRole('button', { name: '保存' })).toBeDisabled()
    await userEvent.clear(again)
    await userEvent.type(again, '発表は 11/8 に変更')
    await userEvent.click(canvas.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(revise).toHaveBeenCalledWith({
        memoryId: target.memoryId,
        content: '発表は 11/8 に変更',
        expected: target.content,
      }),
    )
    await waitFor(() => expect(canvas.queryByRole('textbox', { name: '記憶の内容' })).toBeNull())
  }}
/>
<Story
  name="Correct a memory that changed meanwhile"
  beforeEach={() => {
    current = memories
    revise.mockClear()
  }}
  asChild
  play={async ({ canvas }) => {
    const [pencil] = canvas.getAllByRole('button', { name: 'この記憶を編集' })
    if (!pencil) throw new Error('Missing edit button')
    await userEvent.click(pencil)
    const field = await canvas.findByRole('textbox', { name: '記憶の内容' })
    await userEvent.clear(field)
    await userEvent.type(field, '発表は 11/8 に変更')
    await expect(canvas.queryByRole('button', { name: '上書き保存' })).toBeNull()
    current = memories.map((memory, index) =>
      index === 0 ? { ...memory, content: '発表は 11/9 に変更' } : memory,
    )
    const overwrite = await canvas.findByRole('button', { name: '上書き保存' })
    await expect(canvas.getByText('発表は 11/9 に変更')).toBeVisible()
    await expect(field).toHaveValue('発表は 11/8 に変更')
    await userEvent.click(overwrite)
    await waitFor(() =>
      expect(revise).toHaveBeenCalledWith({
        memoryId: memories[0]?.memoryId,
        content: '発表は 11/8 に変更',
        expected: '発表は 11/9 に変更',
      }),
    )
  }}
>
  <AgentMemories memories={current} onrevise={revise} />
</Story>
<Story
  name="Empty"
  args={{ memories: [] }}
  play={async ({ canvas }) => {
    await expect(canvas.getByRole('status')).toHaveTextContent('まだ何も覚えていません')
    await expect(canvas.queryByRole('searchbox')).toBeNull()
  }}
/>
