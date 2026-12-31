<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent } from 'storybook/test'
  import Loading from './Loading.svelte'

  const retry = fn()
  const { Story } = defineMeta({
    title: 'Primitives/Loading',
    component: Loading,
    args: { label: 'ファイル一覧を読み込んでいます…', onretry: retry },
  })
</script>

<Story name="Loading" />
<Story
  name="Slow"
  args={{ slowMs: 200 }}
  play={async ({ canvas }) => {
    retry.mockClear()
    await userEvent.click(await canvas.findByRole('button', { name: '読み込み直す' }))
    await expect(retry).toHaveBeenCalledOnce()
    await expect(canvas.getByText('ファイル一覧を読み込んでいます…')).toBeVisible()
    await expect(await canvas.findByText('読み込みに時間がかかっています。')).toBeVisible()
  }}
/>
