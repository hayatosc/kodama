<script module lang="ts">
  import { defineMeta } from '@storybook/sveltekit'
  import { expect, fn, userEvent, waitFor } from 'storybook/test'
  import {
    answerWork,
    resolveWorkApproval,
    workProgress,
    workProgressView,
  } from '#testing/workspace-remote.js'
  import WorkDecision from './WorkDecision.svelte'
  import type { WorkProgressCall, WorkspaceWorkSummary } from '@kodama/agents/protocol'

  const { Story } = defineMeta({
    title: 'Kodama/WorkDecision',
    component: WorkDecision,
    tags: ['autodocs'],
  })

  const author = 'グローバルサプライチェーン最適化・需要予測アシスタント（関東第二営業部）'

  function waiting(
    status: 'waiting_input' | 'waiting_approval',
    pending: WorkProgressCall[],
  ): () => void {
    return () => {
      answerWork.mockClear()
      resolveWorkApproval.mockClear()
      workProgress.mockReturnValue({
        current: { ...workProgressView, status, pending },
        error: undefined,
        refresh: fn(async () => undefined),
      })
    }
  }
</script>

<script lang="ts">
  const work: WorkspaceWorkSummary = {
    workId: 'work-1',
    workspaceId: '019abf00-0000-7000-8000-000000000010',
    assigneeAgentId: '019abf00-0000-7000-8000-000000000011',
    title: '四半期の売上・粗利・解約率を地域別に集計し、前年同期との差が大きい項目を三つ選ぶ',
    status: 'waiting_input',
    revision: 1,
    updatedAt: 1,
    link: '/',
  }
</script>

<Story
  name="One answer"
  args={{ work, author, refresh: async () => undefined, open: () => undefined }}
  beforeEach={waiting('waiting_input', [
    {
      approvalId: 'question-1',
      kind: 'question',
      question: 'どちらの方針で進めますか？',
      maxSelections: 1,
      choices: [
        { index: 0, label: '方針A', detail: '短く要点だけ報告する' },
        { index: 1, label: '方針B', detail: '根拠と手順も含めて報告する' },
      ],
      expiresAt: Date.now() + 86_400_000,
    },
  ])}
  play={async ({ canvas }) => {
    const send = await canvas.findByRole('button', { name: '回答する' })
    await expect(send).toBeDisabled()
    await userEvent.click(canvas.getByRole('radio', { name: /方針B/ }))
    await userEvent.click(send)
    await waitFor(() =>
      expect(answerWork).toHaveBeenCalledWith(expect.objectContaining({ selected: [1] })),
    )
  }}
/>

<Story
  name="Several answers"
  args={{ work, author, refresh: async () => undefined, open: () => undefined }}
  beforeEach={waiting('waiting_input', [
    {
      approvalId: 'question-2',
      kind: 'question',
      question: '報告に含める項目を選んでください。',
      maxSelections: 2,
      choices: [
        { index: 0, label: '売上', detail: '地域別の合計' },
        { index: 1, label: '粗利', detail: '前年同期との差' },
        { index: 2, label: '解約率', detail: '月ごとの推移' },
      ],
    },
  ])}
  play={async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('checkbox', { name: /売上/ }))
    await userEvent.click(canvas.getByRole('checkbox', { name: /粗利/ }))
    await expect(canvas.getByRole('checkbox', { name: /解約率/ })).toBeDisabled()
    await userEvent.click(canvas.getByRole('button', { name: '回答する' }))
    await waitFor(() =>
      expect(answerWork).toHaveBeenCalledWith(expect.objectContaining({ selected: [0, 1] })),
    )
  }}
/>

<Story
  name="Approval"
  args={{ work, author, refresh: async () => undefined, open: () => undefined }}
  beforeEach={waiting('waiting_approval', [
    {
      approvalId: 'approval-1',
      kind: 'approval',
      toolName: 'create_artifact',
      target: '2026年度第3四半期_地域別売上・粗利・解約率の集計_最終版.xlsx',
      reason: 'Tool create_artifact requires operator approval before execution',
      expiresAt: Date.now() + 86_400_000,
    },
  ])}
  play={async ({ canvas }) => {
    await expect(await canvas.findByText('許可する操作: ファイルの作成')).toBeVisible()
    await expect(canvas.queryByText(/requires operator approval/)).toBeNull()
    await userEvent.click(canvas.getByRole('button', { name: 'この作業はすべて承認' }))
    await waitFor(() =>
      expect(resolveWorkApproval).toHaveBeenLastCalledWith(
        expect.objectContaining({ decision: 'approve', scope: 'work' }),
      ),
    )
    await waitFor(() => expect(canvas.getByRole('button', { name: '承認' })).toBeEnabled())
    await userEvent.click(canvas.getByRole('button', { name: '承認' }))
    await waitFor(() =>
      expect(resolveWorkApproval).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ scope: 'work' }),
      ),
    )
  }}
/>
