<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent } from 'storybook/test'
  import ConversationLoading from './ConversationLoading.svelte'

  const retry = fn()
  const { Story } = defineMeta({
    title: 'Kodama/ConversationLoading',
    component: ConversationLoading,
    args: { onretry: retry },
  })
</script>

<Story name="Loading" />
<Story
  name="Slow"
  args={{ slowMs: 50 }}
  play={async ({ canvas }) => {
    retry.mockClear()
    await userEvent.click(await canvas.findByRole('button', { name: '読み込み直す' }))
    await expect(retry).toHaveBeenCalledOnce()
    await expect(await canvas.findByText(/時間がかかっています/)).toBeVisible()
  }}
/>
