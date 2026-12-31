<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent, waitFor, within } from 'storybook/test'
  import { createAgent } from '#testing/settings-remote.js'
  import { agentRows } from '#testing/settings.js'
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
    await expect(
      await body.findByText('プリセットから作成', { selector: '[data-slot="dropdown-menu-item"]' }),
    ).toBeVisible()
    await expect(
      await body.findByText('名前を付けて作成', { selector: '[data-slot="dropdown-menu-item"]' }),
    ).toBeVisible()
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
    await userEvent.click(
      await body.findByText('プリセットから作成', { selector: '[data-slot="dropdown-menu-item"]' }),
    )
    await waitFor(() =>
      expect(body.getByRole('heading', { name: 'プリセットから作成' })).toBeVisible(),
    )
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
    await waitFor(() =>
      expect(body.getByRole('heading', { name: 'プリセットから作成' })).toBeVisible(),
    )
    await expect(body.getByText('たまご博士')).toBeVisible()
    const dialog = body.getByRole('dialog')
    await expect(dialog.scrollTop).toBe(0)
    await expect(dialog.scrollWidth).toBe(dialog.clientWidth)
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
    await expect(created).toHaveBeenCalledWith(expect.anything(), 'open')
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
    const body = within(document.body)
    async function openDialog() {
      await userEvent.click(canvas.getByRole('button', { name: '新しいエージェントを作成' }))
      await userEvent.click(
        await body.findByText('名前を付けて作成', { selector: '[data-slot="dropdown-menu-item"]' }),
      )
      return body.findByRole('dialog', { name: '新しいエージェントを作成' })
    }
    const dialog = await openDialog()
    await expect(within(dialog).getByRole('button', { name: '作成' })).toBeDisabled()
    await userEvent.type(within(dialog).getByLabelText('名前'), 'Ops Helper')
    await expect(within(dialog).getAllByRole('textbox')).toHaveLength(1)
    expect(dialog.scrollHeight).toBe(dialog.clientHeight)
    await userEvent.click(within(dialog).getByRole('button', { name: '変更' }))
    await expect(within(dialog).getByRole('radiogroup', { name: '鳥の種類' })).toBeVisible()
    await userEvent.click(within(dialog).getByRole('button', { name: '作成' }))
    await waitFor(() => expect(created).toHaveBeenCalledTimes(1))
    await expect(created).toHaveBeenCalledWith(expect.anything(), 'open')
    await waitFor(() => expect(body.queryByRole('dialog')).toBeNull())
    const next = await openDialog()
    expect(within(next).queryByRole('radiogroup')).toBeNull()
    const input = within(next).getByLabelText('名前')
    await expect(input).toHaveValue('')
    await expect(input).toHaveFocus()
    expect(input.matches(':user-invalid')).toBe(false)
    await expect(within(next).getByRole('button', { name: '作成' })).toBeDisabled()
    await userEvent.click(within(next).getByRole('button', { name: 'キャンセル' }))
    await waitFor(() => expect(body.queryByRole('dialog')).toBeNull())
  }}
>
  <div class="flex justify-end p-8">
    <AgentCreateMenu variant="ghost-icon" oncreated={created} />
  </div>
</Story>

<Story
  name="Unknown outcome retries the same creation"
  tags={['!dev', '!autodocs']}
  asChild
  beforeEach={() => {
    created.mockClear()
    createAgent.mockClear()
  }}
  play={async ({ canvas }) => {
    createAgent.mockRejectedValueOnce({
      status: 502,
      body: { message: 'Network connection lost.' },
    })
    const body = within(document.body)
    await userEvent.click(canvas.getByRole('button', { name: '新しいエージェントを作成' }))
    await userEvent.click(
      await body.findByText('名前を付けて作成', { selector: '[data-slot="dropdown-menu-item"]' }),
    )
    const dialog = within(await body.findByRole('dialog', { name: '新しいエージェントを作成' }))
    await userEvent.type(dialog.getByLabelText('名前'), '集計')
    await userEvent.click(dialog.getByRole('button', { name: '作成' }))
    await waitFor(() => expect(dialog.getByRole('button', { name: '作成' })).toBeEnabled())
    await userEvent.click(dialog.getByRole('button', { name: '作成' }))
    await waitFor(() => expect(created).toHaveBeenCalledOnce())
    const [first, second] = createAgent.mock.calls.map(([input]) => input.requestId)
    expect(first).toBeDefined()
    expect(second).toBe(first)
  }}
>
  <div class="flex justify-end p-8">
    <AgentCreateMenu variant="ghost-icon" oncreated={created} />
  </div>
</Story>

<Story
  name="Dismiss during creation"
  asChild
  beforeEach={() => {
    created.mockClear()
  }}
  play={async ({ canvas }) => {
    const agent = agentRows[0]
    if (!agent) throw new Error('Missing agent')
    const response = Promise.withResolvers<typeof agent>()
    createAgent.mockReturnValueOnce(response.promise)
    const body = within(document.body)
    async function openDialog() {
      await userEvent.click(canvas.getByRole('button', { name: '新しいエージェントを作成' }))
      await userEvent.click(
        await body.findByText('名前を付けて作成', { selector: '[data-slot="dropdown-menu-item"]' }),
      )
      return body.findByRole('dialog', { name: '新しいエージェントを作成' })
    }
    const first = within(await openDialog())
    await userEvent.type(first.getByLabelText('名前'), '集計')
    await userEvent.click(first.getByRole('button', { name: '作成' }))
    await expect(first.getByRole('button', { name: '作成中' })).toBeDisabled()
    await userEvent.click(first.getByRole('button', { name: '閉じる' }))
    await waitFor(() => expect(body.queryByRole('dialog')).toBeNull())
    const next = within(await openDialog())
    const input = next.getByLabelText('名前')
    await expect(input).toHaveFocus()
    await expect(input).toHaveValue('')
    await userEvent.type(input, '分析')
    await expect(next.getByRole('button', { name: '作成' })).toBeEnabled()
    response.resolve({ ...agent, displayName: '集計' })
    await waitFor(() =>
      expect(created).toHaveBeenCalledWith(
        expect.objectContaining({ displayName: '集計' }),
        'refresh',
      ),
    )
    await expect(input).toHaveValue('分析')
    await expect(input).toHaveFocus()
    await userEvent.click(next.getByRole('button', { name: 'キャンセル' }))
  }}
>
  <div class="flex justify-end p-8">
    <AgentCreateMenu variant="ghost-icon" oncreated={created} />
  </div>
</Story>
