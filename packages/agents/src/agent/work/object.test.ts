import { env, exports } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import { management, newAgentId } from '../../testing/management.ts'
import {
  isMemoryAgentRequest,
  requestBody,
  textResponse,
  toolCallResponse,
} from '../../testing/model.ts'
import { applyOperation } from '../../memory/store/records.service.ts'
import { memoryDb, workspaceScope } from '../../memory/store/db.ts'
import { workObjectName } from '../../lib/work-object-name.ts'
import {
  deleteWork,
  insertWork,
  getWork,
  getWorkByRequest,
  saveWorkSubmission,
  updateWorkStatus,
} from '../../control-plane/work.repository.ts'
import { aggregateUsage } from '../../control-plane/workflows/usage-sync.service.ts'
import { readUsage } from '../../control-plane/usage.service.ts'
import { credentialCall } from '../../testing/credentials.ts'
import { waitForAnswer } from '../../testing/rpc.ts'
import { updateAgentVersions } from '../../testing/test-db.repository.ts'
import { findAgentById } from '../../control-plane/registry.repository.ts'

const bodies: string[] = []

async function readyAgent(): Promise<string> {
  const id = await newAgentId()
  await updateAgentVersions(management, { agentId: id, currentVersion: 1, appliedVersion: 1 })
  return id
}

beforeAll(() => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const body = requestBody(init)
    if (!isMemoryAgentRequest(body)) bodies.push(body)
    if (isMemoryAgentRequest(body)) return textResponse('')
    return textResponse('Work answer')
  })
})

async function waitApplied(agentId: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const agent = await exports.default.getAgent(agentId)
        return agent.desiredVersion === agent.appliedVersion
      },
      { timeout: 20_000 },
    )
    .toBe(true)
}

describe('independent work runtime', () => {
  it('starts from an operator message idempotently and keeps work objects separate', async () => {
    const research = await readyAgent()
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
    const now = Date.now()
    const memory = memoryDb(env.MEMORY_DB)
    const context = { opId: uuidv7(), jobId: 'job', runId: 'run', actor: 'test', now }
    for (const [scope, content] of [
      [`agent:${research}`, 'OWN_MEMORY_TOKEN'],
      [workspaceScope(workspaceA.workspaceId), 'ROOM_A_MEMORY_TOKEN'],
      [workspaceScope(workspaceB.workspaceId), 'ROOM_B_MEMORY_TOKEN'],
    ] as const) {
      await applyOperation(
        memory,
        { ...context, opId: uuidv7() },
        {
          type: 'write',
          record: {
            scope,
            kind: 'fact',
            content,
            origin: 'extraction',
            sourceKind: 'workspace',
            sourceAgentId: research,
            observedAt: now,
          },
        },
      )
    }
    const first = await exports.default.startWork({
      requestId: 'work-request-a',
      workspaceId: workspaceA.workspaceId,
      sourceMessageId: sentA.message.messageId,
      assigneeAgentId: research,
      title: '比較A',
      context: '前回の比較の続き',
    })
    expect(first.status).toBe('running')
    expect(first.workspaceId).toBe(workspaceA.workspaceId)
    expect(first.submissionId).toBeTypeOf('number')
    await expect
      .poll(() => bodies.some((body) => body.includes('Work: 比較A')), {
        timeout: 15_000,
      })
      .toBe(true)
    const workBody = bodies.find((body) => body.includes('Work: 比較A')) ?? ''
    expect(workBody).toContain('前回の比較の続き')
    expect(workBody).toContain('OWN_MEMORY_TOKEN')
    expect(workBody).toContain('ROOM_A_MEMORY_TOKEN')
    expect(workBody).not.toContain('ROOM_B_MEMORY_TOKEN')
    expect(workBody).toContain('"name":"memory_search"')
    expect(workBody).toContain('"name":"skill_read"')
    expect(workBody).toContain('"name":"list_skills"')
    expect(workBody).not.toContain('"name":"propose_handoff"')
    expect(workBody).not.toContain('"name":"discover_workspaces"')
    expect(workBody).not.toContain('"name":"mcp_registration"')
    expect(workBody).not.toContain('"name":"execute_code"')
    expect(workBody).not.toContain('"name":"task_read"')
    expect((await findAgentById(management, research))?.appliedVersion).toBe(1)
    const replay = await exports.default.startWork({
      requestId: 'work-request-a',
      workspaceId: workspaceA.workspaceId,
      sourceMessageId: sentA.message.messageId,
      assigneeAgentId: research,
      title: '比較A',
      context: '前回の比較の続き',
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
    expect((await exports.default.readWork(workspaceA.workspaceId, first.workId)).workId).toBe(
      first.workId,
    )
    let wrongRoom = ''
    try {
      await exports.default.readWork(workspaceB.workspaceId, first.workId)
    } catch (error) {
      wrongRoom = String(error)
    }
    expect(wrongRoom).toContain('Unknown work')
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
    const research = await readyAgent()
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
    await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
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
    let inputsError = ''
    try {
      await exports.default.startWork({
        requestId: 'non-empty-inputs',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '入力不可',
        context: '入力不可',
        inputIds: ['input-1'],
      })
    } catch (error) {
      inputsError = String(error)
    }
    expect(inputsError).toContain('work_inputs_unavailable')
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
      sourceContent: sent.message.content,
      workspaceRevision: workspace.revision,
      memberGeneration: 1,
      inputIds: [],
      allowedTools: [],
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
  })

  it('converges parallel starts for the same request onto one work and submission', async () => {
    const research = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '並列開始',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '並列で開始',
    })
    const request = {
      requestId: 'parallel-start',
      workspaceId: workspace.workspaceId,
      sourceMessageId: sent.message.messageId,
      assigneeAgentId: research,
      title: '並列作業',
      context: '並列確認',
    }
    const [left, right] = await Promise.all([
      exports.default.startWork(request),
      exports.default.startWork(request),
    ])
    expect(left.workId).toBe(right.workId)
    expect(left.submissionId).toBeTypeOf('number')
    expect(right.submissionId).toBe(left.submissionId)
  })

  it('fails closed when the source agent configuration is not applied', async () => {
    const sender = await readyAgent()
    const research = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '未適用設定',
      instructions: '',
      memberIds: [sender, research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '開始しないでください',
      mentions: [sender],
    })
    await expect
      .poll(
        async () =>
          (
            await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 50 })
          ).messages.some((message) => message.actor.kind === 'agent'),
        { timeout: 15_000 },
      )
      .toBe(true)
    const member = await findAgentById(management, research)
    expect(member?.currentVersion).not.toBe(member?.appliedVersion)
    const work = await exports.default.startWork({
      requestId: 'unapplied-config',
      workspaceId: workspace.workspaceId,
      sourceMessageId: sent.message.messageId,
      assigneeAgentId: research,
      title: '未適用',
      context: '未適用',
    })
    expect(work.status).toBe('failed')
    expect(work.error).toBe('work_agent_unavailable')
  })

  it('tracks independent usage cursors for two work rooms and the agent DM', async () => {
    const research = await newAgentId()
    const workspaceA = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '利用量A',
      instructions: '',
      memberIds: [research],
    })
    const workspaceB = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '利用量B',
      instructions: '',
      memberIds: [research],
    })
    const sentA = await exports.default.sendWorkspaceMessage(workspaceA.workspaceId, {
      requestId: uuidv7(),
      content: '利用量を計測A',
    })
    const sentB = await exports.default.sendWorkspaceMessage(workspaceB.workspaceId, {
      requestId: uuidv7(),
      content: '利用量を計測B',
    })
    await waitApplied(research)
    const first = await exports.default.startWork({
      requestId: 'usage-work-a',
      workspaceId: workspaceA.workspaceId,
      sourceMessageId: sentA.message.messageId,
      assigneeAgentId: research,
      title: '利用量A',
      context: '計測A',
    })
    const second = await exports.default.startWork({
      requestId: 'usage-work-b',
      workspaceId: workspaceB.workspaceId,
      sourceMessageId: sentB.message.messageId,
      assigneeAgentId: research,
      title: '利用量B',
      context: '計測B',
    })
    const dmRequest = crypto.randomUUID()
    await exports.default.sendMessage(research, { requestId: dmRequest, content: 'DM利用量' })
    await waitForAnswer(research, dmRequest)
    const workA = env.AGENTS.getByName(workObjectName(research, first.workId))
    const workB = env.AGENTS.getByName(workObjectName(research, second.workId))
    const dm = env.AGENTS.getByName(research)
    const terminal = async (stub: typeof dm) => {
      const page = await stub.usageSince(0, 20)
      if (page.more || page.rows.length === 0) throw new Error('usage not terminal yet')
      return page
    }
    await expect
      .poll(async () => (await terminal(workA)).rows.length, { timeout: 20_000 })
      .toBeGreaterThan(0)
    await expect
      .poll(async () => (await terminal(workB)).rows.length, { timeout: 20_000 })
      .toBeGreaterThan(0)
    await expect
      .poll(async () => (await terminal(dm)).rows.length, { timeout: 20_000 })
      .toBeGreaterThan(0)
    const pages = [await terminal(workA), await terminal(workB), await terminal(dm)]
    const rows = pages.flatMap((page) => page.rows)
    expect(rows.every((row) => row.chargedAgentId === research)).toBe(true)
    const expectedAttempts = rows.length
    const expectedTokens = rows.reduce((sum, row) => sum + (row.totalTokens ?? 0), 0)
    const call = { ...credentialCall(), source: 'system' as const }
    await aggregateUsage(call)
    const day = new Date().toISOString().slice(0, 10)
    const next = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
    const query = { from: day, to: next, groupBy: 'agent' as const, agentId: research, limit: 200 }
    const firstReport = await exports.default.usage(query)
    expect(firstReport.groups.reduce((sum, group) => sum + group.attempts, 0)).toBe(
      expectedAttempts,
    )
    expect(firstReport.groups.reduce((sum, group) => sum + group.reported.totalTokens, 0)).toBe(
      expectedTokens,
    )
    await aggregateUsage(call)
    const secondReport = await exports.default.usage(query)
    expect(secondReport.groups.reduce((sum, group) => sum + group.attempts, 0)).toBe(
      expectedAttempts,
    )
    expect(secondReport.groups.reduce((sum, group) => sum + group.reported.totalTokens, 0)).toBe(
      expectedTokens,
    )
  })

  it('stops returning work content after the assignee leaves the room', async () => {
    const research = await newAgentId()
    const other = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '退会確認',
      instructions: '',
      memberIds: [research, other],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '退会前の作業',
    })
    const work = await exports.default.startWork({
      requestId: 'leave-work',
      workspaceId: workspace.workspaceId,
      sourceMessageId: sent.message.messageId,
      assigneeAgentId: research,
      title: '退会',
      context: '退会確認',
    })
    await exports.default.changeWorkspaceMembers(workspace.workspaceId, {
      requestId: uuidv7(),
      memberIds: [other],
    })
    await expect(
      Promise.resolve(exports.default.readWork(workspace.workspaceId, work.workId)),
    ).rejects.toThrow('Unknown work')
  })

  it('narrows allowedTools per work request and includes them in replay payload comparison', async () => {
    const research = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: 'ツール制限',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '制限作業',
    })
    const request = {
      requestId: 'allowed-tools-work',
      workspaceId: workspace.workspaceId,
      sourceMessageId: sent.message.messageId,
      assigneeAgentId: research,
      title: '制限',
      context: '制限確認',
      allowedTools: ['web_search'],
    }
    await waitApplied(research)
    const work = await exports.default.startWork(request)
    expect(work.status).toBe('running')
    await expect(
      Promise.resolve(
        exports.default.startWork({ ...request, allowedTools: ['current_time', 'web_search'] }),
      ),
    ).rejects.toThrow('work_conflict')
    let forbidden = ''
    try {
      await exports.default.startWork({
        ...request,
        requestId: 'allowed-tools-forbidden',
        allowedTools: ['propose_handoff'],
      })
    } catch (error) {
      forbidden = String(error)
    }
    expect(forbidden).toContain('work_tool_forbidden')
    const zero = await exports.default.startWork({
      ...request,
      requestId: 'allowed-tools-zero',
      context: 'ゼロ制限確認',
      allowedTools: [],
    })
    expect(zero.allowedTools).toEqual([])
    await expect
      .poll(() => bodies.some((body) => body.includes('ゼロ制限確認')), { timeout: 15_000 })
      .toBe(true)
    const zeroBody = bodies.find((body) => body.includes('ゼロ制限確認')) ?? ''
    expect(zeroBody).not.toContain('"name":"memory_search"')
    expect(zeroBody).not.toContain('"name":"skill_read"')
    expect(zeroBody).not.toContain('"name":"list_skills"')
  })

  it('runs a real memory_search tool call and sends only own and room memory to the next model', async () => {
    const research = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '記憶検索室',
      instructions: '',
      memberIds: [research],
    })
    const other = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '別室記憶',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '記憶検索を開始',
    })
    await expect
      .poll(
        async () =>
          (
            await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 50 })
          ).messages.some((message) => message.actor.kind === 'agent'),
        { timeout: 15_000 },
      )
      .toBe(true)
    const now = Date.now()
    const memory = memoryDb(env.MEMORY_DB)
    const context = { opId: uuidv7(), jobId: 'job', runId: 'run', actor: 'test', now }
    for (const [scope, content] of [
      [`agent:${research}`, 'searchneedle ownmemorytoken'],
      [workspaceScope(workspace.workspaceId), 'searchneedle roommemorytoken'],
      [workspaceScope(other.workspaceId), 'searchneedle otherroomtoken'],
    ] as const) {
      await applyOperation(
        memory,
        { ...context, opId: uuidv7() },
        {
          type: 'write',
          record: {
            scope,
            kind: 'fact',
            content,
            origin: 'extraction',
            sourceKind: 'workspace',
            sourceAgentId: research,
            observedAt: now,
          },
        },
      )
    }
    const original = vi.mocked(fetch).getMockImplementation()
    const workBodies: string[] = []
    let called = false
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (body.includes('記憶検索を開始') && !body.includes('function_call_output')) {
        workBodies.push(body)
        if (!called) {
          called = true
          return toolCallResponse({ name: 'memory_search', arguments: { query: 'searchneedle' } })
        }
      }
      if (body.includes('function_call_output')) workBodies.push(body)
      return textResponse('Work answer')
    })
    try {
      const work = await exports.default.startWork({
        requestId: 'memory-tool-work',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '記憶検索',
        context: '記憶検索',
      })
      expect(work.status).toBe('running')
      await expect
        .poll(() => workBodies.some((body) => body.includes('function_call_output')), {
          timeout: 20_000,
        })
        .toBe(true)
      const resultBody = workBodies.find((body) => body.includes('function_call_output')) ?? ''
      const parsed: unknown = JSON.parse(resultBody)
      const input =
        typeof parsed === 'object' &&
        parsed !== null &&
        'input' in parsed &&
        Array.isArray(parsed.input)
          ? parsed.input
          : []
      const outputs = input
        .filter(
          (item): item is { type: string; output?: unknown } =>
            typeof item === 'object' &&
            item !== null &&
            'type' in item &&
            item.type === 'function_call_output',
        )
        .map((item) =>
          typeof item.output === 'string' ? item.output : JSON.stringify(item.output),
        )
        .join('\n')
      expect(outputs).toContain('ownmemorytoken')
      expect(outputs).toContain('roommemorytoken')
      expect(outputs).not.toContain('otherroomtoken')
      expect(outputs.toLowerCase()).not.toContain('error')
    } finally {
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
    }
  }, 30_000)

  it('rejects a disallowed extension tool before execution and denies it when allowedTools is empty', async () => {
    const research = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '許可ツール確認',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: 'ツール拒否確認',
    })
    await expect
      .poll(
        async () =>
          (
            await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 50 })
          ).messages.some((message) => message.actor.kind === 'agent'),
        { timeout: 15_000 },
      )
      .toBe(true)
    const original = vi.mocked(fetch).getMockImplementation()
    let called = false
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (body.includes('ツール拒否確認') && !body.includes('function_call_output') && !called) {
        called = true
        return toolCallResponse({ name: 'memory_search', arguments: { query: 'memorytoken' } })
      }
      return textResponse('Work answer')
    })
    try {
      const work = await exports.default.startWork({
        requestId: 'deny-tool-work',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: 'ツール拒否',
        context: 'ツール拒否',
        allowedTools: ['web_search'],
      })
      await expect
        .poll(
          async () => {
            const row = await getWork(management, work.workId)
            return row?.status === 'failed' ? row.error : undefined
          },
          { timeout: 20_000 },
        )
        .toBe('work_tool_forbidden')
    } finally {
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
    }
    const emptyWorkspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '空許可ツール確認',
      instructions: '',
      memberIds: [research],
    })
    const emptySent = await exports.default.sendWorkspaceMessage(emptyWorkspace.workspaceId, {
      requestId: uuidv7(),
      content: '空許可ツール確認',
    })
    await expect
      .poll(
        async () =>
          (
            await exports.default.workspaceTimeline(emptyWorkspace.workspaceId, { limit: 50 })
          ).messages.some((message) => message.actor.kind === 'agent'),
        { timeout: 15_000 },
      )
      .toBe(true)
    let emptyCalled = false
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (
        body.includes('空許可ツール確認') &&
        !body.includes('function_call_output') &&
        !emptyCalled
      ) {
        emptyCalled = true
        return toolCallResponse({ name: 'memory_search', arguments: { query: 'memorytoken' } })
      }
      return textResponse('Work answer')
    })
    try {
      const work = await exports.default.startWork({
        requestId: 'deny-empty-tools-work',
        workspaceId: emptyWorkspace.workspaceId,
        sourceMessageId: emptySent.message.messageId,
        assigneeAgentId: research,
        title: '空許可',
        context: '空許可',
        allowedTools: [],
      })
      await expect
        .poll(
          async () => {
            const row = await getWork(management, work.workId)
            return row?.status === 'failed' ? row.error : undefined
          },
          { timeout: 20_000 },
        )
        .toBe('work_tool_forbidden')
    } finally {
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
    }
  }, 45_000)

  it('stops before the next model call without charging after the room is archived', async () => {
    const research = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '途中アーカイブ',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '途中で停止する作業',
    })
    await expect
      .poll(
        async () =>
          (
            await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 50 })
          ).messages.some((message) => message.actor.kind === 'agent'),
        { timeout: 15_000 },
      )
      .toBe(true)
    const original = vi.mocked(fetch).getMockImplementation()
    let modelCalls = 0
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (body.includes('途中で停止する作業')) {
        modelCalls += 1
        await exports.default.archiveWorkspace(workspace.workspaceId, { requestId: uuidv7() })
        return toolCallResponse({ name: 'memory_search', arguments: { query: 'memorytoken' } })
      }
      return textResponse('Work answer')
    })
    try {
      const work = await exports.default.startWork({
        requestId: 'archive-mid-work',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '途中停止',
        context: '途中停止',
      })
      const stub = env.AGENTS.getByName(workObjectName(research, work.workId))
      await expect
        .poll(
          async () => {
            const page = await stub.usageSince(0, 20)
            return page.more || page.rows.length === 0 ? 0 : page.rows.length
          },
          { timeout: 20_000 },
        )
        .toBe(1)
      expect(modelCalls).toBe(1)
      const page = await stub.usageSince(0, 20)
      expect(page.rows).toHaveLength(1)
    } finally {
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
    }
  }, 30_000)

  it('clears usage freshness for 41 idle works after advancing daily sweeps', async () => {
    const research = await readyAgent()
    const now = Date.now()
    for (let index = 0; index < 41; index++) {
      const workId = uuidv7()
      await insertWork(management, {
        workId,
        workspaceId: uuidv7(),
        sourceAgentId: research,
        sourceMessageId: `source-${index}`,
        sourceRequestId: `sweep-${index}`,
        assigneeAgentId: research,
        title: `sweep ${index}`,
        context: 'sweep check',
        sourceContent: 'sweep source',
        workspaceRevision: 1,
        memberGeneration: 1,
        inputIds: [],
        status: 'completed',
        revision: 1,
        createdAt: now + index,
        updatedAt: now + index,
      })
    }
    const base = credentialCall()
    const day = new Date(now).toISOString().slice(0, 10)
    const endDay = new Date(now + 4 * 86_400_000).toISOString().slice(0, 10)
    const query = { from: day, to: endDay, groupBy: 'day' as const }
    const sweepTimes = [now, now + 86_400_000, now + 2 * 86_400_000]
    for (const [index, time] of sweepTimes.entries()) {
      await aggregateUsage({ ...base, now: time })
      const report = await readUsage(management, { ...query, limit: 20 }, time)
      expect(report.freshness.incomplete).toBe(index < 2)
    }
    const staleTime = now + 2 * 86_400_000 + 27 * 3_600_000
    await management
      .prepare(
        "UPDATE usage_ingestion SET updated_at = ?, caught_up = 1 WHERE agent_id NOT LIKE 'work:%'",
      )
      .bind(staleTime)
      .run()
    const stale = await readUsage(management, { ...query, limit: 20 }, staleTime)
    expect(stale.freshness.incomplete).toBe(true)
  }, 60_000)

  it('preserves a concurrent failure when saving the submission id', async () => {
    const research = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '送信ID保存確認',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '送信ID保存確認を開始',
    })
    await expect
      .poll(
        async () =>
          (
            await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 50 })
          ).messages.some((message) => message.actor.kind === 'agent'),
        { timeout: 15_000 },
      )
      .toBe(true)
    const original = vi.mocked(fetch).getMockImplementation()
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      return textResponse('完了')
    })
    await management
      .prepare(
        `CREATE TRIGGER test_work_submission_failure
         AFTER UPDATE OF status ON works
         WHEN OLD.status = 'queued' AND NEW.status = 'running'
           AND NEW.source_request_id = 'submission-race'
         BEGIN
           UPDATE works
           SET status = 'failed', error = 'tool_guard_failed',
               revision = revision + 1, updated_at = NEW.updated_at
           WHERE work_id = NEW.work_id;
         END`,
      )
      .run()
    try {
      const result = await exports.default.startWork({
        requestId: 'submission-race',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '送信ID保存',
        context: '送信ID保存',
      })
      expect(result.status).toBe('failed')
      expect(result.error).toBe('tool_guard_failed')
      const persisted = await getWorkByRequest(management, workspace.workspaceId, 'submission-race')
      if (persisted === undefined) throw new Error('Missing persisted work')
      expect(persisted.status).toBe('failed')
      expect(persisted.error).toBe('tool_guard_failed')
      expect(persisted.submissionId).toBeUndefined()
      const replay = await exports.default.startWork({
        requestId: 'submission-race',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '送信ID保存',
        context: '送信ID保存',
      })
      expect(replay.workId).toBe(persisted.workId)
      expect(replay.status).toBe('failed')
      expect(replay.error).toBe('tool_guard_failed')
      const works = await management
        .prepare('SELECT COUNT(*) AS count FROM works WHERE source_request_id = ?')
        .bind('submission-race')
        .first<{ count: number }>()
      expect(works?.count).toBe(1)
      const saved = await saveWorkSubmission(
        management,
        persisted.workId,
        persisted.revision,
        999,
        Date.now(),
      )
      expect(saved).toBe(false)
      const unchanged = await getWork(management, persisted.workId)
      expect(unchanged?.status).toBe('failed')
      expect(unchanged?.error).toBe('tool_guard_failed')
      expect(unchanged?.revision).toBe(persisted.revision)
    } finally {
      await management.prepare('DROP TRIGGER IF EXISTS test_work_submission_failure').run()
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
    }
  }, 60_000)

  it('fails work when model authority is rejected before the first call', async () => {
    const research = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: 'モデル前認可',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: 'モデル前認可を確認',
    })
    await expect
      .poll(
        async () =>
          (
            await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 50 })
          ).messages.some((message) => message.actor.kind === 'agent'),
        { timeout: 15_000 },
      )
      .toBe(true)
    await management
      .prepare(
        `CREATE TRIGGER test_work_model_guard
         AFTER UPDATE OF status ON works
         WHEN OLD.status = 'queued' AND NEW.status = 'running'
           AND NEW.source_request_id = 'model-guard'
         BEGIN
           UPDATE agents SET status = 'paused'
           WHERE agent_id = NEW.assignee_agent_id;
         END`,
      )
      .run()
    try {
      await exports.default.startWork({
        requestId: 'model-guard',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: 'モデル前認可',
        context: 'モデル前認可',
      })
      await expect
        .poll(
          async () =>
            (await getWorkByRequest(management, workspace.workspaceId, 'model-guard'))?.status,
          { timeout: 15_000 },
        )
        .toBe('failed')
      const failed = await getWorkByRequest(management, workspace.workspaceId, 'model-guard')
      expect(failed?.error).toBe('work_unauthorized')
    } finally {
      await management.prepare('DROP TRIGGER IF EXISTS test_work_model_guard').run()
      await exports.default.resumeAgent(research)
    }
  }, 60_000)

  it('retries a failed status write that lost the submission save race', async () => {
    const research = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '失敗書込競合',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '失敗書込競合を確認',
    })
    await expect
      .poll(
        async () =>
          (
            await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 50 })
          ).messages.some((message) => message.actor.kind === 'agent'),
        { timeout: 15_000 },
      )
      .toBe(true)
    await management
      .prepare(
        `CREATE TRIGGER test_work_fail_cas_race
         BEFORE UPDATE OF status ON works
         WHEN OLD.status = 'running' AND NEW.status = 'failed'
           AND OLD.submission_id IS NULL AND OLD.source_request_id = 'fail-cas'
         BEGIN
           UPDATE works SET submission_id = 777, revision = revision + 1
           WHERE work_id = OLD.work_id;
         END`,
      )
      .run()
    await management
      .prepare(
        `CREATE TRIGGER test_work_fail_model_guard
         AFTER UPDATE OF status ON works
         WHEN OLD.status = 'queued' AND NEW.status = 'running'
           AND NEW.source_request_id = 'fail-cas'
         BEGIN
           UPDATE agents SET status = 'paused'
           WHERE agent_id = NEW.assignee_agent_id;
         END`,
      )
      .run()
    try {
      await exports.default.startWork({
        requestId: 'fail-cas',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '失敗書込競合',
        context: '失敗書込競合',
      })
      await expect
        .poll(
          async () =>
            (await getWorkByRequest(management, workspace.workspaceId, 'fail-cas'))?.status,
          { timeout: 15_000 },
        )
        .toBe('failed')
      const failed = await getWorkByRequest(management, workspace.workspaceId, 'fail-cas')
      expect(failed?.error).toBe('work_unauthorized')
    } finally {
      await management.prepare('DROP TRIGGER IF EXISTS test_work_fail_cas_race').run()
      await management.prepare('DROP TRIGGER IF EXISTS test_work_fail_model_guard').run()
      await exports.default.resumeAgent(research)
    }
  }, 60_000)

  it('keeps the saved submission id when a later status write omits it', async () => {
    const research = await readyAgent()
    const workId = uuidv7()
    const now = Date.now()
    await insertWork(management, {
      workId,
      workspaceId: uuidv7(),
      sourceAgentId: research,
      sourceMessageId: uuidv7(),
      sourceRequestId: 'keep-submission',
      assigneeAgentId: research,
      title: '送信IDの保持',
      context: '',
      sourceContent: '依頼',
      workspaceRevision: 1,
      memberGeneration: 1,
      inputIds: [],
      status: 'queued',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })
    try {
      expect(await updateWorkStatus(management, workId, 1, 'running', now)).toBe(true)
      expect(await saveWorkSubmission(management, workId, 2, 42, now)).toBe(true)
      expect(
        await updateWorkStatus(
          management,
          workId,
          3,
          'failed',
          now,
          undefined,
          'work_unauthorized',
        ),
      ).toBe(true)
      expect(await getWork(management, workId)).toMatchObject({
        status: 'failed',
        submissionId: 42,
        error: 'work_unauthorized',
      })
    } finally {
      await deleteWork(management, workId)
    }
  })
})
