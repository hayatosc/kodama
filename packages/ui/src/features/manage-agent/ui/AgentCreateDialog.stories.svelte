<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent, waitFor, within } from 'storybook/test'
  import AgentCreateMenu from './AgentCreateMenu.svelte'
  import AgentPresetDialog from './AgentPresetDialog.svelte'

  const adopted = fn(async () => {})

  const { Story } = defineMeta({
    title: 'Kodama/AgentCreateMenu',
    component: AgentCreateMenu,
    tags: ['autodocs'],
    parameters: {
      docs: {
        description: {
          component:
            'Add-agent trigger menu splitting creation into one-click preset adoption and manual creation.',
        },
      },
    },
  })
</script>

<Story
  name="MenuOpen"
  asChild
  play={async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: '新しいエージェントを作成' }))
    const body = within(document.body)
    await expect(body.getByRole('button', { name: 'プリセットから作成' })).toBeVisible()
    await expect(body.getByRole('button', { name: 'マニュアルで作成' })).toBeVisible()
  }}
>
  <div class="flex justify-end p-8">
    <AgentCreateMenu variant="icon" />
  </div>
</Story>

<Story
  name="PresetDialog"
  asChild
  play={async () => {
    const body = within(document.body)
    await expect(body.getByRole('heading', { name: 'プリセットから作成' })).toBeVisible()
    await expect(body.getByText('たまご博士')).toBeVisible()
    await expect(body.getByRole('button', { name: 'お迎えする' })).toBeEnabled()
  }}
>
  <AgentPresetDialog open />
</Story>

<Story
  name="AdoptFromPreset"
  asChild
  beforeEach={() => {
    adopted.mockClear()
  }}
  play={async () => {
    const body = within(document.body)
    await userEvent.click(body.getByRole('button', { name: 'お迎えする' }))
    await waitFor(() => expect(adopted).toHaveBeenCalledTimes(1))
  }}
>
  <AgentPresetDialog open oncreated={adopted} />
</Story>
