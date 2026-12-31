<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent, waitFor, within } from 'storybook/test'
  import {
    confirmHandoff,
    dismissHandoff,
    handoffDestination,
    retryHandoff,
    updateHandoff,
    workspace,
  } from '#testing/workspace-remote.js'
  import HandoffCards from './HandoffCards.svelte'

  const reload = fn(async () => {})
  let refreshed = $state(false)
  let rosterChanged = $state(false)
  let destinationChanged = $state(false)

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
  const rooms = workspace().current.workspaces
  const renamedRooms = rooms.map((room) => ({
    ...room,
    name: '調査の続き',
    members: [
      {
        agentId,
        displayName: 'メイン',
        status: 'active' as const,
        participation: 'normal' as const,
      },
    ],
    revision: room.revision + 1,
    updatedAt: room.updatedAt + 86_400_000,
  }))
  const choices = [
    {
      ...base,
      state: 'proposed' as const,
      candidateWorkspaceIds: [
        ...rooms.map((room) => room.workspaceId),
        '019abf00-0000-7000-8000-000000000030',
      ],
    },
  ]
  const reselected = choices.map((item) => ({
    ...item,
    selectedWorkspaceId: '019abf00-0000-7000-8000-000000000030',
    requestText: '別の画面で投稿先を変更',
    revision: 2,
  }))
  const editedElsewhere = newProposal.map((item) => ({
    ...item,
    requestText: '別の画面で直した依頼',
    revision: 2,
  }))
  const opening = [{ ...base, state: 'sending' as const, revision: 2 }]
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

<Story asChild name="New workspace proposal">
  <div class="p-4">
    <HandoffCards {agentId} {requestId} {agents} workspaces={[]} items={newProposal} />
  </div>
</Story>

<Story
  asChild
  name="Open proposal follows live membership"
  tags={['!dev', '!autodocs']}
  play={async ({ canvasElement }) => {
    rosterChanged = false
    const canvas = within(canvasElement)
    const choice = await canvas.findByRole('radio', {
      name: /研究メンバー.*根拠を添えて簡潔に返す。.*research/s,
    })
    await userEvent.click(choice)
    rosterChanged = true
    await expect(
      await canvas.findByRole('radio', { name: /調査の続き.*根拠を添えて簡潔に返す。.*メイン/s }),
    ).toBeChecked()
    await expect(canvas.queryByText(/research/)).toBeNull()
    const [updated, other] = handoffDestination.mock.results.slice(-2)
    if (updated?.type !== 'return' || other?.type !== 'return')
      throw new Error('Expected room lookups')
    await expect(updated.value.refresh).toHaveBeenCalledTimes(1)
    await expect(other.value.refresh).not.toHaveBeenCalled()
  }}
>
  <div class="p-4">
    <HandoffCards
      {agentId}
      {requestId}
      {agents}
      workspaces={rosterChanged ? renamedRooms : rooms}
      items={choices}
    />
  </div>
</Story>

<Story
  asChild
  name="Newer proposal replaces a local choice"
  tags={['!dev', '!autodocs']}
  play={async ({ canvasElement }) => {
    destinationChanged = false
    const canvas = within(canvasElement)
    const first = await canvas.findByRole('radio', { name: /研究メンバー/ })
    await userEvent.click(first)
    await expect(first).toBeChecked()
    destinationChanged = true
    await waitFor(() => expect(first).not.toBeChecked())
    await expect(canvas.getByRole('radio', { name: 'ワークスペース' })).toBeChecked()
    await expect(
      canvas.getByRole('radiogroup', {
        name: /^どのワークスペース(を開きますか|に投稿しますか)？$/,
      }),
    ).toBeVisible()
  }}
>
  <div class="p-4">
    <HandoffCards
      {agentId}
      {requestId}
      {agents}
      workspaces={rooms}
      items={destinationChanged ? reselected : choices}
    />
  </div>
</Story>

<Story
  asChild
  name="Failed handoff"
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvas.getByText(base.requestText)).toBeVisible()
    await expect(canvas.queryByText(/比較の前提/)).toBeNull()
    await expect(canvas.getByRole('button', { name: '再試行' })).toBeEnabled()
  }}
>
  <div class="p-4">
    <HandoffCards
      {agentId}
      {requestId}
      {agents}
      workspaces={[]}
      items={[{ ...base, action: 'send', state: 'failed', summary: '比較の前提' }]}
    />
  </div>
</Story>

<Story asChild name="Posted receipt">
  <div class="p-4">
    <HandoffCards {agentId} {requestId} {agents} workspaces={[]} items={receipt} />
  </div>
</Story>

<Story
  asChild
  name="Posted without a recipient"
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByRole('status')).toHaveTextContent(
      '宛先を指定して返信してください',
    )
    await expect(canvas.getByRole('link', { name: '投稿を開く' })).toHaveAttribute(
      'href',
      receiptLink,
    )
    await expect(canvas.queryByRole('button', { name: '再試行' })).toBeNull()
  }}
>
  <div class="p-4">
    <HandoffCards
      {agentId}
      {requestId}
      {agents}
      workspaces={[]}
      items={receipt.map((item) => ({ ...item, needsMemberSelection: true }))}
    />
  </div>
</Story>

<Story
  asChild
  name="Dismissed while receipt refresh fails"
  tags={['!dev', '!autodocs']}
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
    await expect(await canvas.findByText('提案を閉じました')).toBeVisible()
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
  tags={['!dev', '!autodocs']}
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
  tags={['!dev', '!autodocs']}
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

<Story
  asChild
  name="Draft waits for review after another tab edits"
  tags={['!dev', '!autodocs']}
  play={async ({ canvasElement }) => {
    refreshed = false
    updateHandoff.mockClear()
    updateHandoff.mockImplementationOnce(async () => {
      throw new Error('handoff_conflict')
    })
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: 'ワークスペースの設定を編集' }))
    await expect(canvas.queryByRole('textbox', { name: '依頼内容' })).toBeNull()
    await userEvent.type(canvas.getByRole('textbox', { name: 'ワークスペース名' }), '（改）')
    await userEvent.click(canvas.getByRole('button', { name: '作成して開く' }))
    await expect(await canvas.findByText(/別の画面でこの提案が更新されました/)).toBeVisible()
    await expect(canvas.getByRole('button', { name: '作成して開く' })).toBeDisabled()
    await userEvent.click(canvas.getByRole('button', { name: '最新の内容を読み込む' }))
    await expect(canvas.getByRole('button', { name: '作成して開く' })).toBeEnabled()
    await expect(updateHandoff).toHaveBeenCalledTimes(1)
    await expect(updateHandoff).toHaveBeenCalledWith({
      handoffKey: base.handoffKey,
      expectedRevision: 1,
      newWorkspace: { ...newProposal[0]?.newWorkspace, name: '比較の次ステップ（改）' },
    })
  }}
>
  <div class="p-4">
    <HandoffCards
      {agentId}
      {requestId}
      {agents}
      workspaces={[]}
      items={refreshed ? editedElsewhere : newProposal}
      onchanged={() => {
        refreshed = true
      }}
    />
  </div>
</Story>

<Story
  asChild
  name="Interrupted open"
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvas.getByText('開いています…')).toBeVisible()
    await expect(canvas.queryByText(/投稿/)).toBeNull()
    await expect(canvas.getByRole('button', { name: '再試行' })).toBeEnabled()
  }}
>
  <div class="p-4">
    <HandoffCards {agentId} {requestId} {agents} workspaces={[]} items={opening} />
  </div>
</Story>

<Story
  asChild
  name="Long proposals, one refused"
  play={async ({ canvasElement }) => {
    confirmHandoff.mockImplementationOnce(async () => {
      throw new Error('handoff_conflict')
    })
    const canvas = within(canvasElement)
    const cards = canvas.getAllByRole('region')
    const [first, second] = cards.map((card) => within(card))
    if (!first || !second) throw new Error('Missing cards')
    await userEvent.click(first.getByRole('button', { name: '作成して投稿' }))
    await expect(await first.findByRole('alert')).toHaveTextContent('提案の内容が更新されています')
    await expect(second.queryByRole('alert')).toBeNull()
    await userEvent.click(second.getByRole('button', { name: 'ワークスペースの設定を編集' }))
    await expect(second.getByRole('checkbox', { name: 'research' })).toBeChecked()
    for (const card of cards) await expect(card.scrollWidth).toBe(card.clientWidth)
  }}
>
  <div class="p-4">
    <HandoffCards
      {agentId}
      {requestId}
      agents={[
        ...agents,
        ...Array.from({ length: 12 }, (_, i) => ({
          ...agents[0]!,
          agentId: `019abf00-0000-7000-8000-0000000001${10 + i}`,
          displayName: i
            ? `四半期決算資料のとりまとめと最終確認を担当するエージェント ${i}`
            : 'bartholomew.fitzgerald@northwind-industries-holdings.example.com',
        })),
      ]}
      workspaces={[]}
      items={['handoff-long-1', 'handoff-long-2'].map((handoffKey, i) => ({
        ...base,
        handoffKey,
        action: 'send',
        state: 'proposed',
        requestText:
          'https://example.co.jp/reports/2026/quarterly/very-long-path-without-any-break/summary-final-v12.html の内容を確認し、前年同月との差を表にまとめてください。\n'.repeat(
            8,
          ),
        newWorkspace: {
          name: `2026年度下半期 新規事業検討プロジェクト 定例会の準備と議事録の共有 ${i + 1}`,
          instructions: '出典を添えて、比較の前提も書く。'.repeat(12),
          memberIds: agents.map((agent) => agent.agentId),
        },
      }))}
    />
  </div>
</Story>
