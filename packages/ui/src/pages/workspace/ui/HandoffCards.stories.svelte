<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent, within } from 'storybook/test'
  import { confirmHandoff, dismissHandoff, retryHandoff } from '#testing/workspace-remote.js'
  import HandoffCards from './HandoffCards.svelte'

  const reload = fn(async () => {})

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
  const receiptLink =
    '/workspaces/019abf00-0000-7000-8000-000000000030?message=019abf00-0000-7000-8000-000000000040'
  const sending = [{ ...base, action: 'send' as const, state: 'sending' as const, revision: 2 }]
  const receipt = [
    {
      ...base,
      action: 'send' as const,
      state: 'sent' as const,
      candidateWorkspaceIds: ['019abf00-0000-7000-8000-000000000030'],
      selectedWorkspaceId: '019abf00-0000-7000-8000-000000000030',
      resultWorkspaceId: '019abf00-0000-7000-8000-000000000030',
      resultMessageId: '019abf00-0000-7000-8000-000000000040',
      destinationLink: receiptLink,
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

<Story
  asChild
  name="Interrupted send recovers"
  play={async ({ canvasElement }) => {
    const item = sending[0]
    if (item === undefined) throw new Error('Missing sending item')
    retryHandoff.mockImplementationOnce(async () => ({
      ...item,
      state: 'sent' as const,
      resultWorkspaceId: '019abf00-0000-7000-8000-000000000030',
      resultMessageId: '019abf00-0000-7000-8000-000000000040',
      destinationLink: receiptLink,
      revision: 3,
    }))
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: '再試行' }))
    await expect(await canvas.findByText('ワークスペース に投稿しました')).toBeVisible()
    await expect(retryHandoff).toHaveBeenLastCalledWith({
      handoffKey: item.handoffKey,
      expectedRevision: 2,
    })
  }}
>
  <div class="p-4">
    <HandoffCards {agentId} {requestId} {agents} workspaces={[]} items={sending} />
  </div>
</Story>

<Story
  asChild
  name="Conflict reloads the proposal"
  play={async ({ canvasElement }) => {
    confirmHandoff.mockImplementationOnce(async () => {
      throw new Error('handoff_conflict')
    })
    reload.mockClear()
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: '作成して開く' }))
    await expect(await canvas.findByRole('alert')).toHaveTextContent('提案の内容が更新されています')
    await expect(reload).toHaveBeenCalled()
  }}
>
  <div class="p-4">
    <HandoffCards
      {agentId}
      {requestId}
      {agents}
      workspaces={[]}
      items={newProposal}
      onchanged={reload}
    />
  </div>
</Story>
