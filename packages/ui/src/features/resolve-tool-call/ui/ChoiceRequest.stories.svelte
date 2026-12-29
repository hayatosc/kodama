<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent } from 'storybook/test'
  import ChoiceRequest from './ChoiceRequest.svelte'

  const { Story } = defineMeta({
    title: 'Kodama/ChoiceRequest',
    component: ChoiceRequest,
    tags: ['autodocs'],
    args: {
      approvalId: 'approval-1',
      readOnly: false,
      onresolve: fn(),
      prompt: {
        kind: 'question',
        question: '行き先はどちらにしますか？',
        choices: [
          { label: '京都', detail: '寺社と街歩きを中心にします。' },
          { label: '金沢', detail: '庭園と海の幸を中心にします。' },
        ],
      },
    },
  })
</script>

<Story
  name="Several answers"
  play={async ({ args, canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'すべて選択' }))
    await userEvent.click(canvas.getByRole('button', { name: '2件を回答' }))
    await expect(args.onresolve).toHaveBeenLastCalledWith({
      approvalId: 'approval-1',
      decision: 'approve',
      selected: [0, 1],
    })
  }}
/>

<Story
  name="One answer"
  args={{
    prompt: {
      kind: 'question',
      question: '行き先はどちらにしますか？',
      pickOne: true,
      choices: [
        { label: '京都', detail: '寺社と街歩きを中心にします。' },
        { label: '金沢', detail: '庭園と海の幸を中心にします。' },
      ],
    },
  }}
  play={async ({ args, canvas }) => {
    await expect(canvas.queryByRole('button', { name: 'すべて選択' })).toBeNull()
    await userEvent.click(canvas.getByRole('radio', { name: /京都/ }))
    await userEvent.click(canvas.getByRole('radio', { name: /金沢/ }))
    await userEvent.click(canvas.getByRole('button', { name: '回答する' }))
    await expect(args.onresolve).toHaveBeenLastCalledWith({
      approvalId: 'approval-1',
      decision: 'approve',
      selected: [1],
    })
  }}
/>
