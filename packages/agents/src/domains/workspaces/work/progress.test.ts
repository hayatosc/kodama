import { describe, expect, it } from 'vite-plus/test'
import { safeWorkProgress } from './progress.ts'
import type { DeferredCallView } from '../../../protocol.ts'
import type { WorkRecord } from '../../registry/work-db.ts'

const work: WorkRecord = {
  workId: 'w',
  workspaceId: 'ws',
  sourceAgentId: 'a',
  sourceMessageId: 'm',
  sourceRequestId: 'r',
  assigneeAgentId: 'b',
  memberGeneration: 1,
  title: 't',
  context: '',
  sourceContent: 's',
  workspaceRevision: 1,
  inputIds: [],
  allowedTools: undefined,
  status: 'waiting_approval',
  revision: 1,
  createdAt: 1,
  updatedAt: 1,
}

const approval = (overrides: Partial<DeferredCallView>): DeferredCallView => ({
  approvalId: 'ap',
  toolName: 'create_artifact',
  reason: '確認',
  grantTarget: 'create_artifact',
  argumentsJson: JSON.stringify({ filename: 'report.md', url: 'https://example.test' }),
  state: 'pending',
  expiresAt: Date.now() + 60_000,
  createdAt: 1,
  ...overrides,
})

describe('safe work progress', () => {
  it('does not repeat the tool name and exposes safe target material', () => {
    const progress = safeWorkProgress(work, [approval({})], [])
    expect(progress.pending[0]?.target).toBe('filename: report.md · url: https://example.test')
  })

  it('prefers an explicit grant target distinct from the tool name', () => {
    const progress = safeWorkProgress(work, [approval({ grantTarget: '成果物の保存' })], [])
    expect(progress.pending[0]?.target).toBe('成果物の保存')
  })
})
