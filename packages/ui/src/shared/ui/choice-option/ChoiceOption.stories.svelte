<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, userEvent } from 'storybook/test'
  import { Checkbox } from '../checkbox/index.js'
  import * as RadioGroup from '../radio-group/index.js'
  import ChoiceOption from './ChoiceOption.svelte'
  const { Story } = defineMeta({ title: 'Patterns/ChoiceOption', component: ChoiceOption })
</script>

<script lang="ts">
  let option = $state('once')
  let checked = $state(false)
</script>

<Story
  name="Options"
  asChild
  play={async ({ canvas }) => {
    await userEvent.click(canvas.getByText('会話が終わるまで許可します。'))
    await expect(canvas.getByRole('radio', { name: /会話中/ })).toBeChecked()
    await userEvent.click(canvas.getByText('完了時に通知'))
    await expect(canvas.getByRole('checkbox')).toBeChecked()
  }}
>
  <div class="w-80 max-w-full">
    <RadioGroup.Root aria-label="許可する範囲" bind:value={option}>
      <ChoiceOption label="今回だけ"><RadioGroup.Item value="once" /></ChoiceOption>
      <ChoiceOption label="会話中" detail="会話が終わるまで許可します。">
        <RadioGroup.Item value="session" class="mt-0.5" />
      </ChoiceOption>
    </RadioGroup.Root>
    <ChoiceOption label="完了時に通知"><Checkbox bind:checked /></ChoiceOption>
  </div>
</Story>
