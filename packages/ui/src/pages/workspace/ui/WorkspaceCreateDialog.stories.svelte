<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, mocked, userEvent, waitFor, within } from 'storybook/test'
  import { createWorkspace } from '../api/workspace.remote.js'
  import WorkspaceCreateDialog from './WorkspaceCreateDialog.svelte'
  import type { AgentSummary } from '@kodama/agents/protocol'

  const { Story } = defineMeta({
    title: 'Kodama/WorkspaceCreateDialog',
    component: WorkspaceCreateDialog,
    tags: ['autodocs'],
    parameters: {
      docs: {
        description: {
          component:
            'Creates a Workspace from a name, optional instructions and at least one active working agent.',
        },
        story: { inline: false, height: '560px' },
      },
    },
  })

  const agent = (agentId: string, displayName: string): AgentSummary => ({
    agentId,
    kind: 'working',
    displayName,
    status: 'active',
    desiredVersion: 1,
    appliedVersion: 1,
    pending: false,
    createdAt: 1,
    updatedAt: 1,
  })
  const researchId = '019abf00-0000-7000-8000-000000000011'
  const agents = [
    agent(researchId, 'research'),
    agent('019abf00-0000-7000-8000-000000000012', 'reviewer'),
  ]
</script>

<Story name="Default" args={{ open: true, agents }} />

<Story name="No agents" args={{ open: true, agents: [] }} />

<Story
  name="Create workspace"
  tags={['!dev', '!autodocs']}
  args={{ open: true, agents }}
  play={async () => {
    const create = mocked(createWorkspace)
    create.mockClear()
    const dialog = within(
      await within(document.body).findByRole('dialog', { name: 'ワークスペースを作成' }),
    )
    const submit = dialog.getByRole('button', { name: '作成' })
    await userEvent.type(dialog.getByLabelText('名前'), '研究メンバー')
    await expect(submit).toBeDisabled()
    await userEvent.click(dialog.getByRole('checkbox', { name: 'research' }))
    const instructions = dialog.getByLabelText('指示（任意）')
    await userEvent.click(instructions)
    await userEvent.paste('あ'.repeat(8_001))
    await expect(instructions).toHaveValue('あ'.repeat(8_001))
    await expect(dialog.getByText('8,000文字以内にしてください（現在8,001文字）')).toBeVisible()
    await expect(submit).toBeDisabled()
    await userEvent.clear(instructions)
    await userEvent.click(submit)
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    await expect(create.mock.calls[0]?.[0]).toMatchObject({
      name: '研究メンバー',
      memberIds: [researchId],
    })
  }}
/>
