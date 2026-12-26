<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, userEvent } from 'storybook/test'
  import * as Field from '../field/index.js'
  import { Input } from '../input/index.js'
  import { SearchInput } from '../search-input/index.js'
  import FilterPanel from './FilterPanel.svelte'
  const { Story } = defineMeta({ title: 'Patterns/FilterPanel', component: FilterPanel })
</script>

<Story
  name="Narrow"
  asChild
  play={async ({ canvas }) => {
    const button = canvas.getByRole('button', { name: '絞り込み' })
    await expect(button).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(button)
    const name = canvas.getByLabelText('対象')
    await userEvent.type(name, 'こだま')
    await userEvent.click(button)
    await expect(name).not.toBeVisible()
    await userEvent.click(button)
    await expect(name).toHaveValue('こだま')
  }}
>
  <div class="w-72 max-w-full">
    <FilterPanel>
      {#snippet primary()}<SearchInput label="検索" />{/snippet}
      <Field.Root><Field.Label>対象</Field.Label><Input /></Field.Root>
    </FilterPanel>
  </div>
</Story>
