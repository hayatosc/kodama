<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, userEvent } from 'storybook/test'
  import SearchInput from './SearchInput.svelte'

  const { Story } = defineMeta({
    title: 'Primitives/SearchInput',
    component: SearchInput,
    args: { label: '記憶を検索' },
  })
</script>

<Story
  name="Clear and continue typing"
  play={async ({ canvas }) => {
    const field = canvas.getByRole('searchbox', { name: '記憶を検索' })
    const icon = canvas.getByRole('searchbox').parentElement?.querySelector('svg')
    const center = (node: Element) => {
      const bounds = node.getBoundingClientRect()
      return bounds.top + bounds.height / 2
    }
    if (!icon) throw new Error('Expected a search icon')
    await expect(Math.abs(center(icon) - center(field))).toBeLessThan(1)
    await userEvent.type(field, '朝')
    await expect(Math.abs(center(icon) - center(field))).toBeLessThan(1)
    await userEvent.click(canvas.getByRole('button', { name: '検索をクリア' }))
    await expect(field).toHaveFocus()
    await expect(field).toHaveValue('')
    await userEvent.keyboard('予定{Escape}')
    await expect(field).toHaveFocus()
    await expect(field).toHaveValue('')
  }}
/>
