<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent, waitFor, within } from 'storybook/test'
  import AgentCreateDialog from './AgentCreateDialog.svelte'

  const { Story } = defineMeta({
    title: 'Kodama/AgentCreateDialog',
    component: AgentCreateDialog,
    tags: ['autodocs'],
    args: {
      open: true,
      oncreated: fn(async () => {}),
    },
    parameters: {
      docs: {
        description: {
          component:
            'Dialog for creating a working agent either in one click from a built-in preset or with a custom display name and slug.',
        },
      },
    },
  })
</script>

<Story
  name="WithPresets"
  play={async () => {
    const body = within(document.body)
    await expect(body.getByRole('heading', { name: '新しいエージェントを作成' })).toBeVisible()
    await expect(body.getByText('たまご博士')).toBeVisible()
    await expect(body.getByRole('button', { name: 'お迎えする' })).toBeEnabled()
  }}
/>

<Story
  name="AddFromPreset"
  play={async ({ args }) => {
    const body = within(document.body)
    await userEvent.click(body.getByRole('button', { name: 'お迎えする' }))
    await waitFor(() => expect(args.oncreated).toHaveBeenCalledTimes(1))
  }}
/>
