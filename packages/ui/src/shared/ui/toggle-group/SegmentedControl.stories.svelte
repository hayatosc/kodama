<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, userEvent } from 'storybook/test'
  import SegmentedControl from './SegmentedControl.svelte'

  const { Story } = defineMeta({
    title: 'Primitives/SegmentedControl',
    component: SegmentedControl,
  })
</script>

<script lang="ts">
  let selected = $state('all')
</script>

<Story
  name="Narrow"
  asChild
  play={async ({ canvas }) => {
    const option = canvas.getByRole('button', { name: '接続済み' })
    await userEvent.click(option)
    await expect(option).toHaveAttribute('aria-pressed', 'true')
    await expect(canvas.getByRole('button', { name: 'すべて' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
  }}
>
  <div class="w-72 max-w-full">
    <SegmentedControl
      label="プロバイダーの絞り込み"
      {selected}
      options={[
        { id: 'all', label: 'すべて' },
        { id: 'connected', label: '接続済み' },
        { id: 'subscription', label: 'サブスクリプション' },
        { id: 'key', label: 'API キー' },
      ]}
      onselect={(item) => (selected = item.id)}
    />
  </div>
</Story>
