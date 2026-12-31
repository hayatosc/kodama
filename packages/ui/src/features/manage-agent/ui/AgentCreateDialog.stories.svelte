<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent, waitFor, within } from 'storybook/test'
  import AgentCreateDialog from './AgentCreateDialog.svelte'
  import AgentCreateMenu from './AgentCreateMenu.svelte'
  import AgentPresetDialog from './AgentPresetDialog.svelte'

  const created = fn(async () => {})

  const { Story } = defineMeta({
    title: 'Kodama/AgentCreateMenu',
    component: AgentCreateMenu,
    tags: ['autodocs'],
    parameters: {
      docs: {
        story: { inline: false, height: '600px' },
        description: {
          component:
            'Add-agent trigger menu splitting creation into one-click preset adoption and manual creation.',
        },
      },
    },
  })
</script>

<Story
  name="Creation menu"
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
  name="ButtonVariant"
  tags={['!dev', '!autodocs']}
  asChild
  play={async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: '新しいエージェント' }))
    const body = within(document.body)
    await userEvent.click(body.getByRole('button', { name: 'プリセットから作成' }))
    await expect(body.getByRole('heading', { name: 'プリセットから作成' })).toBeVisible()
    await expect(body.getByText('たまご博士')).toBeVisible()
    await expect(body.getByText('メモ鳥')).toBeVisible()
  }}
>
  <div class="flex justify-end p-8">
    <AgentCreateMenu variant="button" />
  </div>
</Story>

<Story
  name="Choose a preset"
  asChild
  play={async () => {
    const body = within(document.body)
    await expect(body.getByRole('heading', { name: 'プリセットから作成' })).toBeVisible()
    await expect(body.getByText('たまご博士')).toBeVisible()
    await expect(body.getByText('巣箱のドクター')).toBeVisible()
    await expect(body.getByText('メモ鳥')).toBeVisible()
    await expect(body.getByText('記憶の番人')).toBeVisible()
    await expect(body.getByText('常駐中')).toBeVisible()
    await expect(body.getAllByRole('button', { name: 'お迎えする' })).toHaveLength(1)
    await expect(body.getByRole('button', { name: 'お迎えする' })).toBeEnabled()
  }}
>
  <AgentPresetDialog open />
</Story>

<Story name="Manual setup" asChild>
  <AgentCreateDialog open />
</Story>

<Story
  name="AdoptFromPreset"
  tags={['!dev', '!autodocs']}
  asChild
  beforeEach={() => {
    created.mockClear()
  }}
  play={async () => {
    const body = within(document.body)
    await userEvent.click(body.getByRole('button', { name: 'お迎えする' }))
    await waitFor(() => expect(created).toHaveBeenCalledTimes(1))
  }}
>
  <AgentPresetDialog open oncreated={created} />
</Story>

<Story
  name="ManualCreateFlow"
  tags={['!dev', '!autodocs']}
  asChild
  beforeEach={() => {
    created.mockClear()
  }}
  play={async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: '新しいエージェントを作成' }))
    const body = within(document.body)
    await userEvent.click(body.getByRole('button', { name: 'マニュアルで作成' }))
    const dialog = await body.findByRole('dialog')
    await expect(within(dialog).getByRole('button', { name: '作成' })).toBeDisabled()
    await userEvent.type(within(dialog).getByLabelText('名前'), 'Ops Helper')
    await userEvent.type(within(dialog).getByLabelText('スラッグ'), 'ops-helper')
    await userEvent.click(within(dialog).getByRole('button', { name: '作成' }))
    await waitFor(() => expect(created).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(body.queryByRole('dialog')).toBeNull())
  }}
>
  <div class="flex justify-end p-8">
    <AgentCreateMenu variant="ghost-icon" oncreated={created} />
  </div>
</Story>

<Story
  name="ReopenStartsBlank"
  tags={['!dev', '!autodocs']}
  asChild
  play={async ({ canvas }) => {
    const body = within(document.body)
    const reopen = async () => {
      await userEvent.click(canvas.getByRole('button', { name: '新しいエージェントを作成' }))
      await userEvent.click(body.getByRole('button', { name: 'マニュアルで作成' }))
      return within(await body.findByRole('dialog'))
    }
    const first = await reopen()
    await userEvent.type(first.getByLabelText('名前'), 'Draft')
    await userEvent.type(first.getByLabelText('スラッグ'), 'draft')
    await userEvent.click(first.getByRole('button', { name: 'キャンセル' }))
    await waitFor(() => expect(body.queryByRole('dialog')).toBeNull())
    const second = await reopen()
    await expect(second.getByLabelText('名前')).toHaveValue('')
    await expect(second.getByLabelText('スラッグ')).toHaveValue('')
  }}
>
  <div class="flex justify-end p-8">
    <AgentCreateMenu variant="ghost-icon" />
  </div>
</Story>
