import { env, exports } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import { management, newAgentId } from '../../testing/management.ts'
import { isMemoryAgentRequest, requestBody, textResponse } from '../../testing/model.ts'
import { workObjectName } from '../../lib/work-object-name.ts'
import { insertWork, getWork } from '../../control-plane/work.repository.ts'

beforeAll(() => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const body = requestBody(init)
    if (isMemoryAgentRequest(body)) return textResponse('')
    return textResponse('Work answer')
  })
})

describe('independent work runtime', () => {
  it('starts from an operator message idempotently and keeps work objects separate', async () => {
    const research = await newAgentId()
    const workspaceA = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '研究A',
      instructions: '根拠を確認',
      memberIds: [research],
    })
    const workspaceB = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '研究B',
      instructions: '別テーマ',
      memberIds: [research],
    })
    const sentA = await exports.default.sendWorkspaceMessage(workspaceA.workspaceId, {
      requestId: uuidv7(),
      content: '比較を開始してください',
    })
    const sentB = await exports.default.sendWorkspaceMessage(workspaceB.workspaceId, {
      requestId: uuidv7(),
      content: '別の比較を開始してください',
    })
    const first = await exports.default.startWork({
      requestId: 'work-request-a',
      workspaceId: workspaceA.workspaceId,
      sourceMessageId: sentA.message.messageId,
      assigneeAgentId: research,
      title: '比較A',
      context: '前回の比較の続き',
      inputIds: ['input-1'],
    })
    expect(first.status).toBe('running')
    expect(first.workspaceId).toBe(workspaceA.workspaceId)
    expect(first.submissionId).toBeTypeOf('number')
    const replay = await exports.default.startWork({
      requestId: 'work-request-a',
      workspaceId: workspaceA.workspaceId,
      sourceMessageId: sentA.message.messageId,
      assigneeAgentId: research,
      title: '比較A',
      context: '前回の比較の続き',
      inputIds: ['input-1'],
    })
    expect(replay.workId).toBe(first.workId)
    const second = await exports.default.startWork({
      requestId: 'work-request-b',
      workspaceId: workspaceB.workspaceId,
      sourceMessageId: sentB.message.messageId,
      assigneeAgentId: research,
      title: '比較B',
      context: '別テーマの比較',
    })
    expect(second.workId).not.toBe(first.workId)
    expect(second.status).toBe('running')
    let conflict = ''
    try {
      await exports.default.startWork({
        requestId: 'work-request-a',
        workspaceId: workspaceA.workspaceId,
        sourceMessageId: sentA.message.messageId,
        assigneeAgentId: research,
        title: '別タイトル',
        context: '前回の比較の続き',
      })
    } catch (error) {
      conflict = String(error)
    }
    expect(conflict).toContain('work_conflict')
    expect(workObjectName(research, first.workId)).toContain('work:')
  })

  it('rejects peer-authored source messages and fails closed when archived before execution', async () => {
    const research = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '安全確認',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '作業をお願いします',
    })
    const reply = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '進めます',
      mentions: [research],
    })
    await expect
      .poll(
        async () => {
          const timeline = await exports.default.workspaceTimeline(workspace.workspaceId, {
            limit: 50,
          })
          return timeline.messages.some((message) => message.actor.kind === 'agent')
        },
        { timeout: 15_000 },
      )
      .toBe(true)
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 50 })
    const agentMessage = timeline.messages.find((message) => message.actor.kind === 'agent')
    expect(agentMessage).toBeDefined()
    let peerError = ''
    try {
      await exports.default.startWork({
        requestId: 'peer-source',
        workspaceId: workspace.workspaceId,
        sourceMessageId: agentMessage?.messageId ?? '',
        assigneeAgentId: research,
        title: '不正',
        context: '不正',
      })
    } catch (error) {
      peerError = String(error)
    }
    expect(peerError).toContain('work_source_not_operator')
    const workId = uuidv7()
    const now = Date.now()
    await insertWork(management, {
      workId,
      workspaceId: workspace.workspaceId,
      sourceAgentId: research,
      sourceMessageId: sent.message.messageId,
      sourceRequestId: 'queued-before-archive',
      assigneeAgentId: research,
      title: '停止確認',
      context: '停止確認',
      inputIds: [],
      status: 'queued',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })
    await exports.default.archiveWorkspace(workspace.workspaceId, { requestId: uuidv7() })
    const result = await env.AGENTS.getByName(workObjectName(research, workId)).startWork(workId)
    expect(result.status).toBe('failed')
    expect(result.error).toBe('work_unauthorized')
    expect((await getWork(management, workId))?.status).toBe('failed')
    expect(reply.turns.length).toBeGreaterThanOrEqual(0)
  })
})
