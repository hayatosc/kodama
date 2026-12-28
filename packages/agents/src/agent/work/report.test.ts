import { env, exports } from 'cloudflare:workers'
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { workObjectName } from '../../lib/work-object-name.ts'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import { management, newAgentId } from '../../testing/management.ts'
import {
  isMemoryAgentRequest,
  requestBody,
  textAndToolCallResponse,
  textResponse,
  toolCallResponse,
} from '../../testing/model.ts'
import { getWork } from '../../control-plane/work.repository.ts'
import { WorkspaceObject } from '../workspace/object.ts'
import { updateAgentStatus, updateAgentVersions } from '../../testing/test-db.repository.ts'

async function readyAgent(): Promise<string> {
  const id = await newAgentId()
  await updateAgentVersions(management, { agentId: id, currentVersion: 1, appliedVersion: 1 })
  return id
}

describe('work reports', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('publishes final assistant text once as agent reply to source and retries after lost response', async () => {
    const research = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: 'レポート確認',
      instructions: '',
      memberIds: [research],
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (body.includes('Context (selected by operator):')) return textResponse('最終レポート本文')
      return textResponse('了解しました')
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: 'レポートを依頼',
    })
    const work = await exports.default.startWork({
      requestId: 'report-work',
      workspaceId: workspace.workspaceId,
      sourceMessageId: sent.message.messageId,
      assigneeAgentId: research,
      title: 'レポート作業',
      context: '最終回答を報告',
    })
    await expect
      .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
      .toBe('completed')
    const published = await getWork(management, work.workId)
    expect(published?.reportState).toBe('published')
    expect(published?.reportMessageId).toBeTypeOf('string')
    const links = await exports.default.listWorks(workspace.workspaceId)
    vi.spyOn(WorkspaceObject.prototype, 'workspaceWorks').mockResolvedValueOnce(
      links.map((link) => ({ ...link, memberGeneration: 1, updatedAt: 1, revision: 1 })),
    )
    expect((await exports.default.listWorks(workspace.workspaceId))[0]).toMatchObject({
      revision: published?.revision,
      updatedAt: published?.updatedAt,
    })
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 50 })
    const reports = timeline.messages.filter((message) => message.content === '最終レポート本文')
    expect(reports).toHaveLength(1)
    expect(reports[0]?.actor.kind).toBe('agent')
    expect(reports[0]?.replyToMessageId).toBe(sent.message.messageId)
    expect(timeline.turns.filter((turn) => turn.messageId === reports[0]?.messageId)).toHaveLength(
      0,
    )
    const progress = await exports.default.workProgress(workspace.workspaceId, work.workId)
    expect(progress.reportState).toBe('published')
    expect(progress.reportMessageId).toBe(published?.reportMessageId)
    expect(progress.retryable).toBe(false)
    expect(
      progress.history.some((item) => item.role === 'user' && item.text === 'レポートを依頼'),
    ).toBe(true)
    expect(
      progress.history.some(
        (item) => item.role === 'assistant' && item.text.includes('最終レポート本文'),
      ),
    ).toBe(true)
    expect(
      progress.history.some(
        (item) => item.text.startsWith('Work:') || item.text.includes('[Operator approved'),
      ),
    ).toBe(false)
    expect(reports[0]?.workId).toBe(work.workId)
    await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: `work-report-${work.workId}`,
      content: '同名通常送信',
      mentions: [research],
    })
    const afterNormal = await exports.default.workspaceTimeline(workspace.workspaceId, {
      limit: 50,
    })
    expect(
      afterNormal.messages.find((message) => message.content === '同名通常送信')?.workId,
    ).toBeUndefined()
  }, 60_000)

  it('omits tool-only history with secret arguments and reports only assistant prose', async () => {
    const research = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '履歴安全確認',
      instructions: '',
      memberIds: [research],
    })
    let workCalls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (body.includes('Context (selected by operator):')) {
        workCalls += 1
        if (workCalls === 1) {
          return textAndToolCallResponse('途中の本文', {
            name: 'current_time',
            arguments: { secret: 'TOP_SECRET_ARGUMENT' },
          })
        }
        return textResponse('最終レポート本文')
      }
      return textResponse('了解しました')
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '履歴安全確認を依頼',
    })
    const work = await exports.default.startWork({
      requestId: 'report-tool-history',
      workspaceId: workspace.workspaceId,
      sourceMessageId: sent.message.messageId,
      assigneeAgentId: research,
      title: '履歴安全確認',
      context: '最終回答を報告',
    })
    await expect
      .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
      .toBe('completed')
    expect(workCalls).toBeGreaterThanOrEqual(2)
    const progress = await exports.default.workProgress(workspace.workspaceId, work.workId)
    expect(progress.history.some((item) => item.text.includes('TOP_SECRET_ARGUMENT'))).toBe(false)
    expect(
      progress.history.some(
        (item) => item.role === 'assistant' && item.text.includes('途中の本文'),
      ),
    ).toBe(true)
    expect(
      progress.history.some(
        (item) => item.role === 'assistant' && item.text.includes('最終レポート本文'),
      ),
    ).toBe(true)
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 50 })
    expect(
      timeline.messages.some((message) => message.content.includes('TOP_SECRET_ARGUMENT')),
    ).toBe(false)
  }, 60_000)

  it('omits tool-only history with secret arguments', async () => {
    const research = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: 'ツール履歴確認',
      instructions: '',
      memberIds: [research],
    })
    let workCalls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (body.includes('Context (selected by operator):')) {
        workCalls += 1
        if (workCalls === 1) {
          return toolCallResponse({
            name: 'current_time',
            arguments: { secret: 'TOOL_ONLY_SECRET' },
          })
        }
        return textResponse('ツール後の報告')
      }
      return textResponse('了解しました')
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: 'ツール履歴確認を依頼',
    })
    const work = await exports.default.startWork({
      requestId: 'report-tool-only-history',
      workspaceId: workspace.workspaceId,
      sourceMessageId: sent.message.messageId,
      assigneeAgentId: research,
      title: 'ツール履歴確認',
      context: '報告する',
    })
    await expect
      .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
      .toBe('completed')
    expect(workCalls).toBeGreaterThanOrEqual(2)
    const progress = await exports.default.workProgress(workspace.workspaceId, work.workId)
    expect(progress.history.some((item) => item.text.includes('TOOL_ONLY_SECRET'))).toBe(false)
    expect(
      progress.history.some(
        (item) => item.role === 'assistant' && item.text.includes('ツール後の報告'),
      ),
    ).toBe(true)
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 50 })
    expect(timeline.messages.some((message) => message.content.includes('TOOL_ONLY_SECRET'))).toBe(
      false,
    )
  }, 60_000)

  it('keeps report text and retries when publication transiently fails', async () => {
    const research = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '再送確認',
      instructions: '',
      memberIds: [research],
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (body.includes('Context (selected by operator):')) return textResponse('再送レポート本文')
      return textResponse('了解しました')
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '再送を依頼',
    })
    const spy = vi
      .spyOn(WorkspaceObject.prototype, 'workspacePublishWorkReport')
      .mockRejectedValueOnce(new Error('temporary outage'))
    const work = await exports.default.startWork({
      requestId: 'retry-report-work',
      workspaceId: workspace.workspaceId,
      sourceMessageId: sent.message.messageId,
      assigneeAgentId: research,
      title: '再送作業',
      context: '再送確認',
    })
    await expect
      .poll(async () => (await getWork(management, work.workId))?.reportState, { timeout: 20_000 })
      .toBe('retryable')
    const stub = env.AGENTS.getByName(workObjectName(research, work.workId))
    await runInDurableObject(stub, async (instance) => {
      await instance.alarm()
    })
    expect(spy).toHaveBeenCalledTimes(1)
    await expect
      .poll(async () => (await getWork(management, work.workId))?.reportState, { timeout: 20_000 })
      .toBe('published')
    expect(spy).toHaveBeenCalled()
    expect((await getWork(management, work.workId))?.reportText).toBe('再送レポート本文')
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 50 })
    expect(
      timeline.messages.filter((message) => message.content === '再送レポート本文'),
    ).toHaveLength(1)
  }, 60_000)

  it('does not duplicate after a committed report response is lost and duplicate wakes', async () => {
    const research = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '応答消失確認',
      instructions: '',
      memberIds: [research],
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (body.includes('Context (selected by operator):')) return textResponse('消失レポート本文')
      return textResponse('了解しました')
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '応答消失を依頼',
    })
    const descriptor = Object.getOwnPropertyDescriptor(
      WorkspaceObject.prototype,
      'workspacePublishWorkReport',
    )
    if (descriptor === undefined) throw new Error('missing publish method')
    const originalPublish: WorkspaceObject['workspacePublishWorkReport'] = descriptor.value
    vi.spyOn(WorkspaceObject.prototype, 'workspacePublishWorkReport').mockImplementationOnce(
      async function (this: WorkspaceObject, input) {
        await originalPublish.call(this, input)
        throw new Error('response lost')
      },
    )
    const work = await exports.default.startWork({
      requestId: 'lost-response-work',
      workspaceId: workspace.workspaceId,
      sourceMessageId: sent.message.messageId,
      assigneeAgentId: research,
      title: '応答消失作業',
      context: '応答消失確認',
    })
    await expect
      .poll(async () => (await getWork(management, work.workId))?.reportState, { timeout: 20_000 })
      .toBe('retryable')
    await updateAgentStatus(management, { agentId: research, status: 'paused' })
    const stub = env.AGENTS.getByName(workObjectName(research, work.workId))
    await evictDurableObject(stub)
    await runInDurableObject(stub, async (instance) => {
      await instance.alarm()
    })
    await expect
      .poll(async () => (await getWork(management, work.workId))?.reportState, { timeout: 20_000 })
      .toBe('published')
    await runInDurableObject(stub, async (instance) => {
      await instance.alarm()
    })
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 50 })
    expect(
      timeline.messages.filter((message) => message.content === '消失レポート本文'),
    ).toHaveLength(1)
  }, 60_000)

  it('holds the report while an agent update is pending and publishes it once applied', async () => {
    const research = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '設定反映待ち',
      instructions: '',
      memberIds: [research],
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (!body.includes('Context (selected by operator):')) return textResponse('了解しました')
      return textResponse('反映待ちレポート本文')
    })
    const descriptor = Object.getOwnPropertyDescriptor(
      WorkspaceObject.prototype,
      'workspacePublishWorkReport',
    )
    if (descriptor === undefined) throw new Error('missing publish method')
    const publish: WorkspaceObject['workspacePublishWorkReport'] = descriptor.value
    vi.spyOn(WorkspaceObject.prototype, 'workspacePublishWorkReport').mockImplementationOnce(
      async function (this: WorkspaceObject, input) {
        await updateAgentVersions(management, {
          agentId: research,
          currentVersion: 2,
          appliedVersion: 1,
        })
        return publish.call(this, input)
      },
    )
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '反映待ちを依頼',
    })
    const work = await exports.default.startWork({
      requestId: 'pending-config-report',
      workspaceId: workspace.workspaceId,
      sourceMessageId: sent.message.messageId,
      assigneeAgentId: research,
      title: '反映待ち作業',
      context: '反映待ち',
    })
    await expect
      .poll(async () => (await getWork(management, work.workId))?.reportState, { timeout: 20_000 })
      .toBe('retryable')
    expect((await getWork(management, work.workId))?.status).toBe('running')
    await updateAgentVersions(management, {
      agentId: research,
      currentVersion: 2,
      appliedVersion: 2,
    })
    await expect
      .poll(async () => (await getWork(management, work.workId))?.reportState, { timeout: 30_000 })
      .toBe('published')
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 50 })
    expect(
      timeline.messages.filter((message) => message.content === '反映待ちレポート本文'),
    ).toHaveLength(1)
  }, 60_000)

  it('rejects a waiting report once its room is archived even while an update is pending', async () => {
    const research = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '反映待ち中の終了',
      instructions: '',
      memberIds: [research],
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (!body.includes('Context (selected by operator):')) return textResponse('了解しました')
      await updateAgentVersions(management, {
        agentId: research,
        currentVersion: 2,
        appliedVersion: 1,
      })
      return textResponse('投稿されないレポート')
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '反映待ち中の終了を依頼',
    })
    const work = await exports.default.startWork({
      requestId: 'pending-config-archive',
      workspaceId: workspace.workspaceId,
      sourceMessageId: sent.message.messageId,
      assigneeAgentId: research,
      title: '終了作業',
      context: '終了',
    })
    await expect
      .poll(async () => (await getWork(management, work.workId))?.reportState, { timeout: 20_000 })
      .toBe('retryable')
    const publish = vi.spyOn(WorkspaceObject.prototype, 'workspacePublishWorkReport')
    await exports.default.archiveWorkspace(workspace.workspaceId, { requestId: uuidv7() })
    await expect
      .poll(async () => (await getWork(management, work.workId))?.reportState, { timeout: 30_000 })
      .toBe('rejected')
    expect(publish).not.toHaveBeenCalled()
    publish.mockRestore()
  }, 60_000)

  it('preserves rejected report text and denies old work after archive or leave/rejoin', async () => {
    const research = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '拒否確認',
      instructions: '',
      memberIds: [research],
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (body.includes('Context (selected by operator):')) return textResponse('拒否レポート本文')
      return textResponse('了解しました')
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '拒否を依頼',
    })
    const descriptor = Object.getOwnPropertyDescriptor(
      WorkspaceObject.prototype,
      'workspacePublishWorkReport',
    )
    if (descriptor === undefined) throw new Error('missing publish method')
    const originalPublish: WorkspaceObject['workspacePublishWorkReport'] = descriptor.value
    vi.spyOn(WorkspaceObject.prototype, 'workspacePublishWorkReport').mockImplementationOnce(
      async function (this: WorkspaceObject, input) {
        await exports.default.archiveWorkspace(input.workspaceId, { requestId: uuidv7() })
        return originalPublish.call(this, input)
      },
    )
    const work = await exports.default.startWork({
      requestId: 'rejected-report-work',
      workspaceId: workspace.workspaceId,
      sourceMessageId: sent.message.messageId,
      assigneeAgentId: research,
      title: '拒否作業',
      context: '拒否確認',
    })
    await expect
      .poll(async () => (await getWork(management, work.workId))?.reportState, { timeout: 20_000 })
      .toBe('rejected')
    const rejected = await getWork(management, work.workId)
    expect(rejected?.status).toBe('completed')
    expect(rejected?.reportText).toBe('拒否レポート本文')
    await expect(
      Promise.resolve(exports.default.readWork(workspace.workspaceId, work.workId)),
    ).rejects.toThrow('Unknown work')
    await expect(
      Promise.resolve(exports.default.listWorks(workspace.workspaceId)),
    ).resolves.toEqual([])
  }, 60_000)

  it('denies old work after leave and rejoin while keeping the room active', async () => {
    const research = await readyAgent()
    const other = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '再参加確認',
      instructions: '',
      memberIds: [research, other],
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (body.includes('Context (selected by operator):')) return textResponse('在室レポート本文')
      return textResponse('了解しました')
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '在室を依頼',
    })
    const work = await exports.default.startWork({
      requestId: 'leave-rejoin-work',
      workspaceId: workspace.workspaceId,
      sourceMessageId: sent.message.messageId,
      assigneeAgentId: research,
      title: '在室作業',
      context: '在室確認',
    })
    await expect
      .poll(async () => (await getWork(management, work.workId))?.reportState, { timeout: 20_000 })
      .toBe('published')
    expect((await exports.default.listWorks(workspace.workspaceId)).map((w) => w.workId)).toContain(
      work.workId,
    )
    await exports.default.changeWorkspaceMembers(workspace.workspaceId, {
      requestId: uuidv7(),
      memberIds: [other],
    })
    expect(await exports.default.listWorks(workspace.workspaceId)).toEqual([])
    await expect(
      Promise.resolve(exports.default.readWork(workspace.workspaceId, work.workId)),
    ).rejects.toThrow('Unknown work')
    await expect(
      Promise.resolve(
        exports.default.pauseWork(workspace.workspaceId, work.workId, { requestId: 'pause-old' }),
      ),
    ).rejects.toThrow('work_unauthorized')
    await exports.default.changeWorkspaceMembers(workspace.workspaceId, {
      requestId: uuidv7(),
      memberIds: [research, other],
    })
    expect(await exports.default.listWorks(workspace.workspaceId)).toEqual([])
    await expect(
      Promise.resolve(exports.default.readWork(workspace.workspaceId, work.workId)),
    ).rejects.toThrow('Unknown work')
  }, 60_000)
})
