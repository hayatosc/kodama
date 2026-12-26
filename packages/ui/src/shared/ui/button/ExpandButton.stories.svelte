<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, userEvent } from 'storybook/test'
  import ExpandButton from './ExpandButton.svelte'

  const { Story } = defineMeta({
    title: 'Primitives/ExpandButton',
    component: ExpandButton,
    args: { expandLabel: 'ほか3件を表示', collapseLabel: '表示を減らす' },
  })
</script>

<Story
  name="Default"
  play={async ({ canvas }) => {
    const button = canvas.getByRole('button', { name: 'ほか3件を表示' })
    await userEvent.click(button)
    await expect(button).toHaveAttribute('aria-expanded', 'true')
    await expect(button).toHaveAccessibleName('表示を減らす')
    await userEvent.keyboard('{Enter}')
    await expect(button).toHaveAttribute('aria-expanded', 'false')
  }}
/>
<Story
  name="Icon only"
  args={{ iconOnly: true, expandLabel: '全文を表示', collapseLabel: '本文を折りたたむ' }}
/>
