<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, userEvent, within } from 'storybook/test'
  import { dismissHandoff } from '#testing/workspace-remote.js'
  import HandoffCards from './HandoffCards.svelte'

  const { Story } = defineMeta({
    title: 'Kodama/HandoffCards',
    component: HandoffCards,
    tags: ['autodocs'],
  })
</script>

<script lang="ts">
  const agentId = '019abf00-0000-7000-8000-000000000010'
  const requestId = '019abf00-0000-7000-8000-000000000020'
  const base = {
    handoffKey: 'handoff-story-1',
    action: 'open' as const,
    sourceAgentId: agentId,
    sourceRequestId: requestId,
    sourceSubmissionIds: [requestId],
    mainAgentId: agentId,
    mainGeneration: 1,
    candidateWorkspaceIds: [],
    requestText: '次の比較を進める',
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
  }
  const agents = [
    {
      agentId,
      displayName: 'メイン',
      kind: 'working' as const,
      status: 'active' as const,
      desiredVersion: 1,
      appliedVersion: 1,
      pending: false,
      createdAt: 1,
      updatedAt: 1,
    },
    {
      agentId: '019abf00-0000-7000-8000-000000000011',
      displayName: 'research',
      kind: 'working' as const,
      status: 'active' as const,
      desiredVersion: 1,
      appliedVersion: 1,
      pending: false,
      createdAt: 1,
      updatedAt: 1,
    },
  ]
  const newProposal = [
    {
      ...base,
      state: 'proposed' as const,
      newWorkspace: {
        name: '比較の次ステップ',
        instructions: '評価指標の比較を続ける',
        memberIds: [agentId, '019abf00-0000-7000-8000-000000000011'],
      },
    },
  ]
  const receipt = [
    {
      ...base,
      action: 'send' as const,
      state: 'sent' as const,
      candidateWorkspaceIds: ['019abf00-0000-7000-8000-000000000030'],
      selectedWorkspaceId: '019abf00-0000-7000-8000-000000000030',
      resultWorkspaceId: '019abf00-0000-7000-8000-000000000030',
      resultMessageId: '019abf00-0000-7000-8000-000000000040',
      destinationLink:
        '/workspaces/019abf00-0000-7000-8000-000000000030?message=019abf00-0000-7000-8000-000000000040',
    },
  ]
</script>

<Story name="New workspace proposal">
  <div class="p-4">
    <HandoffCards {agentId} {requestId} {agents} workspaces={[]} items={newProposal} />
  </div>
</Story>

<Story name="Posted receipt">
  <div class="p-4">
    <HandoffCards {agentId} {requestId} {agents} workspaces={[]} items={receipt} />
  </div>
</Story>

<Story
  asChild
  name="Dismissed while receipt refresh fails"
  play={async ({ canvasElement }) => {
    const proposal = newProposal[0]
    if (proposal === undefined) throw new Error('Missing proposal')
    dismissHandoff.mockImplementationOnce(async () => ({
      ...proposal,
      state: 'dismissed' as const,
      revision: 2,
    }))
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: 'ここに残る' }))
    await expect(await canvas.findByText('ここに残りました')).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'ここに残る' })).toBeNull()
    await expect(canvas.queryByRole('button', { name: '開く' })).toBeNull()
  }}
>
  <div class="p-4">
    <HandoffCards
      {agentId}
      {requestId}
      {agents}
      workspaces={[]}
      items={newProposal}
      onchanged={async () => {
        throw new Error('receipt refresh failed')
      }}
    />
  </div>
</Story>
