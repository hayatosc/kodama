import { env, exports } from 'cloudflare:workers'
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { setAlarm } from '../runtime/alarms.ts'
import { beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import { management, newAgentId, updateSettings } from '../../testing/management.ts'
import {
  isMemoryAgentRequest,
  requestBody,
  textResponse,
  toolCallResponse,
} from '../../testing/model.ts'
import { applyOperation } from '../../memory/store/records.service.ts'
import { memoryDb, workspaceScope } from '../../memory/store/db.ts'
import { workObjectName } from '../../lib/work-object-name.ts'
import { workspaceObjectName } from '../../lib/workspace-object-name.ts'
import {
  deleteWork,
  insertWork,
  getWork,
  getWorkByRequest,
  getWorkOperation,
  finishWorkOperation,
  reserveWorkOperation,
  saveWorkSubmission,
  updateWorkStatus,
} from '../../control-plane/work.repository.ts'
import { aggregateUsage } from '../../control-plane/workflows/usage-sync.service.ts'
import { readUsage } from '../../control-plane/usage.service.ts'
import { credentialCall } from '../../testing/credentials.ts'
import { waitForAnswer } from '../../testing/rpc.ts'
import { updateAgentVersions } from '../../testing/test-db.repository.ts'
import { sha256Hex } from '../../lib/hash.ts'
import { stableArgsJson } from '../../lib/stable-args-json.ts'
import { findAgentById } from '../../control-plane/registry.repository.ts'
import { WorkspaceObject } from '../workspace/object.ts'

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
    expect(workBody).toContain('"name":"execute_code"')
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
    const listed = await exports.default.listWorks(workspace.workspaceId)
    expect(listed.find((item) => item.workId === work.workId)?.status).toBe('failed')
    const current = (await findAgentById(management, research))?.currentVersion ?? 1
    await updateAgentVersions(management, {
      agentId: research,
      currentVersion: current,
      appliedVersion: current,
    })
    const offset = bodies.length
    await exports.default.retryWork(workspace.workspaceId, work.workId, {
      requestId: 'retry-unapplied-config',
    })
    await expect
      .poll(() => bodies.slice(offset).find((body) => body.includes('Work: 未適用')), {
        timeout: 15_000,
      })
      .toBeDefined()
    const body = bodies.slice(offset).find((item) => item.includes('Work: 未適用'))
    expect(body).toContain('開始しないでください')
    expect(body).toContain('Context (selected by operator):')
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

  it('projects workspace links and rejects operations on completed work', async () => {
    const research = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: 'ライフサイクル',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: 'ライフサイクル確認',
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
    const work = await exports.default.startWork({
      requestId: 'lifecycle-work',
      workspaceId: workspace.workspaceId,
      sourceMessageId: sent.message.messageId,
      assigneeAgentId: research,
      title: 'ライフサイクル作業',
      context: '状態確認',
    })
    await expect
      .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
      .toBe('completed')
    await expect
      .poll(
        async () => (await exports.default.listWorks(workspace.workspaceId)).map((w) => w.workId),
        {
          timeout: 10_000,
        },
      )
      .toContain(work.workId)
    const linked = (await exports.default.listWorks(workspace.workspaceId)).find(
      (item) => item.workId === work.workId,
    )
    expect(linked?.status).toBe('completed')
    await expect(
      Promise.resolve(
        exports.default.pauseWork(workspace.workspaceId, work.workId, { requestId: 'pause-1' }),
      ),
    ).rejects.toThrow('work_terminal')
    await expect(
      Promise.resolve(
        exports.default.pauseWork(workspace.workspaceId, work.workId, { requestId: 'pause-1' }),
      ),
    ).rejects.toThrow('work_terminal')
    await expect(
      Promise.resolve(
        exports.default.retryWork(workspace.workspaceId, work.workId, { requestId: 'retry-1' }),
      ),
    ).rejects.toThrow('work_not_failed')
  })

  it('defers ask-policy tools and resumes after work approval', async () => {
    const research = await readyAgent()
    await updateSettings(research, {
      tools: ['current_time', 'create_artifact', 'send_outbox'],
      toolPolicy: { create_artifact: 'ask' },
    })
    await waitApplied(research)
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '承認確認',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '承認確認を開始',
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
    let calls = 0
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (body.includes('承認確認を開始')) {
        calls += 1
        if (calls === 1) {
          return toolCallResponse({
            name: 'create_artifact',
            arguments: { filename: 'approved.txt', content: 'approved' },
          })
        }
        if (calls === 2) return textResponse('承認後に完了しました')
      }
      return textResponse('Work answer')
    })
    try {
      const work = await exports.default.startWork({
        requestId: 'approval-work',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '承認作業',
        context: '承認確認',
        allowedTools: ['create_artifact'],
      })
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .toBe('waiting_approval')
      const pending = await exports.default.workDeferredCalls(workspace.workspaceId, work.workId)
      expect(pending).toHaveLength(1)
      expect(pending[0]?.prompt).toBeUndefined()
      const approved = await exports.default.resolveWorkApproval(
        workspace.workspaceId,
        work.workId,
        {
          requestId: 'approve-1',
          approvalId: pending[0]?.approvalId ?? '',
          decision: 'approve',
        },
      )
      expect(approved.state).toBe('approved')
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .toBe('completed')
      expect(calls).toBeGreaterThanOrEqual(2)
    } finally {
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
    }
  }, 60_000)

  it('defers send_outbox questions and requires an answer rather than approval', async () => {
    const research = await readyAgent()
    await updateSettings(research, { tools: ['current_time', 'send_outbox'] })
    await waitApplied(research)
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '質問確認',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '質問確認を開始',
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
    let calls = 0
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      bodies.push(body)
      if (body.includes('質問確認を開始')) {
        calls += 1
        if (calls === 1) {
          return toolCallResponse({
            name: 'send_outbox',
            arguments: {
              summary: 'どちらを選びますか？',
              choices: [
                { label: 'A案', detail: 'A案を選ぶ' },
                { label: 'B案', detail: 'B案を選ぶ' },
              ],
            },
          })
        }
        if (calls === 2) return textResponse('回答を受け取りました')
      }
      return textResponse('Work answer')
    })
    try {
      const work = await exports.default.startWork({
        requestId: 'question-work',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '質問作業',
        context: '質問確認',
        allowedTools: ['send_outbox'],
      })
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .toBe('waiting_input')
      expect(await exports.default.waitingWorkspaces()).toContain(workspace.workspaceId)
      const pending = await exports.default.workDeferredCalls(workspace.workspaceId, work.workId)
      expect(pending).toHaveLength(1)
      expect(pending[0]?.prompt?.kind).toBe('question')
      await expect(
        Promise.resolve(
          exports.default.resolveWorkApproval(workspace.workspaceId, work.workId, {
            requestId: 'wrong-approval',
            approvalId: pending[0]?.approvalId ?? '',
            decision: 'approve',
          }),
        ),
      ).rejects.toThrow('work_question_required')
      await expect(
        Promise.resolve(
          exports.default.answerWork(workspace.workspaceId, work.workId, {
            requestId: 'bad-answer',
            approvalId: pending[0]?.approvalId ?? '',
            selected: [99],
          }),
        ),
      ).rejects.toThrow()
      expect((await getWork(management, work.workId))?.status).toBe('waiting_input')
      const answered = await exports.default.answerWork(workspace.workspaceId, work.workId, {
        requestId: 'answer-1',
        approvalId: pending[0]?.approvalId ?? '',
        selected: [0],
      })
      expect(answered.state).toBe('approved')
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .toBe('completed')
      expect(await exports.default.waitingWorkspaces()).not.toContain(workspace.workspaceId)
      expect(bodies.some((body) => body.includes('A案'))).toBe(true)
    } finally {
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
    }
  }, 60_000)

  it('repairs projection on alarm after eviction without replaying a completed work', async () => {
    const research = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '退避確認',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '退避確認を開始',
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
    const work = await exports.default.startWork({
      requestId: 'evict-work',
      workspaceId: workspace.workspaceId,
      sourceMessageId: sent.message.messageId,
      assigneeAgentId: research,
      title: '退避作業',
      context: '退避確認',
    })
    await expect
      .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
      .toBe('completed')
    const stub = env.AGENTS.getByName(workObjectName(research, work.workId))
    const before = bodies.filter((body) => body.includes('退避確認を開始')).length
    await evictDurableObject(stub)
    await runInDurableObject(stub, async (instance) => {
      await instance.alarm()
    })
    expect(bodies.filter((body) => body.includes('退避確認を開始')).length).toBe(before)
    expect((await exports.default.readWork(workspace.workspaceId, work.workId)).status).toBe(
      'completed',
    )
    expect(
      (await exports.default.listWorks(workspace.workspaceId)).filter(
        (item) => item.workId === work.workId,
      ),
    ).toHaveLength(1)
  }, 60_000)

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

  it('asks once when the operator approves the whole work', async () => {
    const research = await readyAgent()
    await updateSettings(research, {
      tools: ['create_artifact', 'current_time'],
      toolPolicy: { create_artifact: 'ask', current_time: 'ask' },
    })
    await waitApplied(research)
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '一括承認',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '一括承認を開始',
    })
    const first = () =>
      toolCallResponse({
        name: 'create_artifact',
        arguments: { filename: 'one.txt', content: '1' },
      })
    const replies = [
      first,
      first,
      () =>
        toolCallResponse({
          name: 'create_artifact',
          arguments: { filename: 'two.txt', content: '2' },
        }),
      () => toolCallResponse({ name: 'current_time', arguments: {} }),
      () => textResponse('すべて終わりました'),
    ]
    const original = vi.mocked(fetch).getMockImplementation()
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (body.includes('Work: 一括承認作業')) return replies.shift()?.() ?? textResponse('')
      return textResponse('Room answer')
    })
    const status = async (workId: string) => (await getWork(management, workId))?.status
    try {
      const start = (requestId: string) =>
        exports.default.startWork({
          requestId,
          workspaceId: workspace.workspaceId,
          sourceMessageId: sent.message.messageId,
          assigneeAgentId: research,
          title: '一括承認作業',
          context: '',
        })
      const work = await start('approve-all-1')
      await expect.poll(() => status(work.workId), { timeout: 20_000 }).toBe('waiting_approval')
      const [pending] = await exports.default.workDeferredCalls(workspace.workspaceId, work.workId)
      await exports.default.resolveWorkApproval(workspace.workspaceId, work.workId, {
        requestId: 'approve-all',
        approvalId: pending?.approvalId ?? '',
        decision: 'approve',
        scope: 'work',
      })
      await expect.poll(() => status(work.workId), { timeout: 20_000 }).toBe('completed')
      expect(replies).toHaveLength(0)
      expect(
        await exports.default.workDeferredCalls(workspace.workspaceId, work.workId),
      ).toHaveLength(1)

      const second = () =>
        toolCallResponse({
          name: 'create_artifact',
          arguments: { filename: 'two.txt', content: '2' },
        })
      replies.push(first, second, second, first, () => textResponse('一つだけ作りました'))
      const next = await start('approve-all-2')
      const decide = async (request: { decision: 'approve' | 'deny'; scope?: 'work' }) => {
        await expect.poll(() => status(next.workId), { timeout: 20_000 }).toBe('waiting_approval')
        const calls = await exports.default.workDeferredCalls(workspace.workspaceId, next.workId)
        await exports.default.resolveWorkApproval(workspace.workspaceId, next.workId, {
          requestId: uuidv7(),
          approvalId: calls.find((call) => call.state === 'pending')?.approvalId ?? '',
          ...request,
        })
      }
      await decide({ decision: 'deny' })
      await decide({ decision: 'approve', scope: 'work' })
      await expect.poll(() => replies.length, { timeout: 20_000 }).toBeLessThanOrEqual(1)
      await expect.poll(() => status(next.workId), { timeout: 20_000 }).not.toBe('running')
      const files = await exports.default.listWorkspaceWorkFiles(workspace.workspaceId, next.workId)
      expect(files.map((file) => file.filename)).toEqual(['two.txt'])
    } finally {
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
    }
  }, 90_000)

  it('approves two rooms independently across eviction, pause/resume, replay, and deny', async () => {
    const research = await readyAgent()
    await updateSettings(research, {
      tools: ['current_time', 'create_artifact', 'send_outbox'],
      toolPolicy: { create_artifact: 'ask' },
    })
    await waitApplied(research)
    const roomA = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '承認A室',
      instructions: '',
      memberIds: [research],
    })
    const roomB = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '承認B室',
      instructions: '',
      memberIds: [research],
    })
    const sentA = await exports.default.sendWorkspaceMessage(roomA.workspaceId, {
      requestId: uuidv7(),
      content: 'A室承認を開始',
    })
    const sentB = await exports.default.sendWorkspaceMessage(roomB.workspaceId, {
      requestId: uuidv7(),
      content: 'B室承認を開始',
    })
    for (const workspaceId of [roomA.workspaceId, roomB.workspaceId]) {
      await expect
        .poll(
          async () =>
            (await exports.default.workspaceTimeline(workspaceId, { limit: 50 })).messages.some(
              (message) => message.actor.kind === 'agent',
            ),
          { timeout: 15_000 },
        )
        .toBe(true)
    }
    const original = vi.mocked(fetch).getMockImplementation()
    const calls = { A: 0, B: 0 }
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (body.includes('A室承認を開始') || body.includes('approved-a.txt')) {
        calls.A += 1
        if (calls.A <= 2) {
          return toolCallResponse({
            name: 'create_artifact',
            arguments: { filename: 'approved-a.txt', content: 'A' },
          })
        }
        return textResponse('A室の承認後に完了')
      }
      if (body.includes('B室承認を開始') || body.includes('denied-b.txt')) {
        calls.B += 1
        if (body.includes('B室承認を開始') && calls.B === 1) {
          return toolCallResponse({
            name: 'create_artifact',
            arguments: { filename: 'denied-b.txt', content: 'B' },
          })
        }
        return textResponse('B室の拒否を了解')
      }
      return textResponse('DM answer')
    })
    try {
      const workA = await exports.default.startWork({
        requestId: 'room-a-work',
        workspaceId: roomA.workspaceId,
        sourceMessageId: sentA.message.messageId,
        assigneeAgentId: research,
        title: 'A室作業',
        context: 'A室承認',
        allowedTools: ['create_artifact'],
      })
      const workB = await exports.default.startWork({
        requestId: 'room-b-work',
        workspaceId: roomB.workspaceId,
        sourceMessageId: sentB.message.messageId,
        assigneeAgentId: research,
        title: 'B室作業',
        context: 'B室承認',
        allowedTools: ['create_artifact'],
      })
      await expect
        .poll(async () => (await getWork(management, workA.workId))?.status, { timeout: 20_000 })
        .toBe('waiting_approval')
      await expect
        .poll(async () => (await getWork(management, workB.workId))?.status, { timeout: 20_000 })
        .toBe('waiting_approval')
      const pendingA = await exports.default.workDeferredCalls(roomA.workspaceId, workA.workId)
      const pendingB = await exports.default.workDeferredCalls(roomB.workspaceId, workB.workId)
      expect(pendingA).toHaveLength(1)
      expect(pendingB).toHaveLength(1)

      const stubA = env.AGENTS.getByName(workObjectName(research, workA.workId))
      await evictDurableObject(stubA)
      const paused = await exports.default.pauseWork(roomA.workspaceId, workA.workId, {
        requestId: 'pause-room-a',
      })
      expect(paused.status).toBe('paused')
      const resumed = await exports.default.resumeWork(roomA.workspaceId, workA.workId, {
        requestId: 'resume-room-a',
      })
      expect(resumed.status).toBe('waiting_approval')

      const approved = await exports.default.resolveWorkApproval(roomA.workspaceId, workA.workId, {
        requestId: 'approve-room-a',
        approvalId: pendingA[0]?.approvalId ?? '',
        decision: 'approve',
      })
      expect(approved.state).toBe('approved')
      await expect
        .poll(async () => (await getWork(management, workA.workId))?.status, { timeout: 20_000 })
        .toBe('completed')
      const replay = await exports.default.resolveWorkApproval(roomA.workspaceId, workA.workId, {
        requestId: 'approve-room-a',
        approvalId: pendingA[0]?.approvalId ?? '',
        decision: 'approve',
      })
      expect(replay.state).toBe('approved')
      const artifactsAfterApprove = await env.AGENTS.getByName(
        workObjectName(research, workA.workId),
      ).listArtifacts({})
      expect(
        artifactsAfterApprove.filter((item) => item.filename === 'approved-a.txt'),
      ).toHaveLength(1)
      expect(artifactsAfterApprove.filter((item) => item.filename === 'denied-b.txt')).toHaveLength(
        0,
      )
      expect((await getWork(management, workB.workId))?.status).toBe('waiting_approval')
      expect(
        (await exports.default.workDeferredCalls(roomB.workspaceId, workB.workId)).find(
          (call) => call.approvalId === pendingB[0]?.approvalId,
        )?.state,
      ).toBe('pending')

      const denied = await exports.default.resolveWorkApproval(roomB.workspaceId, workB.workId, {
        requestId: 'deny-room-b',
        approvalId: pendingB[0]?.approvalId ?? '',
        decision: 'deny',
      })
      expect(denied.state).toBe('denied')
      await expect
        .poll(async () => (await getWork(management, workB.workId))?.status, { timeout: 20_000 })
        .toBe('completed')
      const artifactsAfterDeny = await env.AGENTS.getByName(
        workObjectName(research, workA.workId),
      ).listArtifacts({})
      expect(artifactsAfterDeny.filter((item) => item.filename === 'approved-a.txt')).toHaveLength(
        1,
      )
      expect(artifactsAfterDeny.filter((item) => item.filename === 'denied-b.txt')).toHaveLength(0)
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
      const dmRequest = uuidv7()
      await exports.default.sendMessage(research, { requestId: dmRequest, content: 'DM確認' })
      await waitForAnswer(research, dmRequest)
    } finally {
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
    }
  }, 90_000)

  it('steers and follows up live work idempotently and rejects conflicting payloads', async () => {
    const research = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '追記確認',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '稼働確認を開始',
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
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let firstWork = true
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (body.includes('稼働確認を開始')) {
        bodies.push(body)
        if (firstWork) {
          firstWork = false
          await gate
        }
        return textResponse('追記確認の応答')
      }
      return textResponse('Work answer')
    })
    try {
      const start = exports.default.startWork({
        requestId: 'steer-work',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '追記作業',
        context: '追記確認',
      })
      await expect
        .poll(async () => (await exports.default.listWorks(workspace.workspaceId))[0]?.status, {
          timeout: 15_000,
        })
        .toBe('running')
      const workId = (await exports.default.listWorks(workspace.workspaceId))[0]?.workId ?? ''
      const follow = await exports.default.followUpWork(workspace.workspaceId, workId, {
        requestId: 'follow-live-1',
        content: '追記その1',
        mode: 'followUp',
      })
      expect(follow.status).toBe('running')
      const replay = await exports.default.followUpWork(workspace.workspaceId, workId, {
        requestId: 'follow-live-1',
        content: '追記その1',
        mode: 'followUp',
      })
      expect(replay.workId).toBe(follow.workId)
      await expect(
        Promise.resolve(
          exports.default.followUpWork(workspace.workspaceId, workId, {
            requestId: 'follow-live-1',
            content: '異なる本文',
            mode: 'followUp',
          }),
        ),
      ).rejects.toThrow('work_conflict')
      await exports.default.followUpWork(workspace.workspaceId, workId, {
        requestId: 'steer-live-1',
        content: '割り込みその1',
        mode: 'steer',
      })
      const concurrent = await Promise.all([
        exports.default.followUpWork(workspace.workspaceId, workId, {
          requestId: 'follow-live-2',
          content: '並行追記2',
          mode: 'followUp',
        }),
        exports.default.followUpWork(workspace.workspaceId, workId, {
          requestId: 'follow-live-3',
          content: '並行追記3',
          mode: 'followUp',
        }),
      ])
      expect(concurrent.map((item) => item.workId)).toEqual([workId, workId])
      release()
      await start
      await expect
        .poll(async () => (await getWork(management, workId))?.status, { timeout: 20_000 })
        .toBe('completed')
      expect(bodies.some((body) => body.includes('追記その1') || body.includes('追記その1'))).toBe(
        true,
      )
      expect(bodies.some((body) => body.includes('割り込みその1'))).toBe(true)
      expect(bodies.some((body) => body.includes('並行追記2'))).toBe(true)
      expect(bodies.some((body) => body.includes('並行追記3'))).toBe(true)
      const historyProgress = await exports.default.workProgress(workspace.workspaceId, workId)
      expect(
        historyProgress.history.some((item) => item.role === 'user' && item.text === '追記その1'),
      ).toBe(true)
      expect(historyProgress.history.some((item) => item.text === '割り込みその1')).toBe(true)
      expect(
        historyProgress.history.every(
          (item) => !item.text.startsWith('Work:') && !item.text.startsWith('[Operator'),
        ),
      ).toBe(true)
    } finally {
      release()
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
    }
  }, 60_000)

  it('pauses, resumes, stops, retries failed work and recovers one pending operation after eviction', async () => {
    const research = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '制御確認',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '制御確認を開始',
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
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let holdFirst = true
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (body.includes('制御確認を開始')) {
        bodies.push(body)
        if (holdFirst) {
          holdFirst = false
          await gate
        }
        return textResponse('制御確認の応答')
      }
      return textResponse('Work answer')
    })
    try {
      const start = exports.default.startWork({
        requestId: 'control-work',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '制御作業',
        context: '制御確認',
      })
      await expect
        .poll(async () => (await exports.default.listWorks(workspace.workspaceId))[0]?.status, {
          timeout: 15_000,
        })
        .toBe('running')
      const workId = (await exports.default.listWorks(workspace.workspaceId))[0]?.workId ?? ''
      const paused = await exports.default.pauseWork(workspace.workspaceId, workId, {
        requestId: 'pause-live',
      })
      expect(paused.status).toBe('paused')
      release()
      void start.catch(() => undefined)
      const resumed = await exports.default.resumeWork(workspace.workspaceId, workId, {
        requestId: 'resume-live',
      })
      expect(resumed.status).toBe('running')
      await expect
        .poll(async () => (await getWork(management, workId))?.status, { timeout: 20_000 })
        .toBe('completed')

      const stoppedSent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: uuidv7(),
        content: '停止確認を開始',
      })
      const originalSecond = vi.mocked(fetch).getMockImplementation()
      vi.mocked(fetch).mockImplementation(async (_input, init) => {
        const body = requestBody(init)
        if (isMemoryAgentRequest(body)) return textResponse('')
        if (body.includes('停止確認を開始')) {
          bodies.push(body)
          return toolCallResponse({
            name: 'send_outbox',
            arguments: {
              summary: '停止前に質問',
              choices: [{ label: '停止案', detail: '停止する' }],
            },
          })
        }
        return textResponse('Work answer')
      })
      const stopStart = exports.default.startWork({
        requestId: 'stop-work',
        workspaceId: workspace.workspaceId,
        sourceMessageId: stoppedSent.message.messageId,
        assigneeAgentId: research,
        title: '停止作業',
        context: '停止確認',
        allowedTools: ['send_outbox'],
      })
      await expect
        .poll(
          async () =>
            (await exports.default.listWorks(workspace.workspaceId)).find(
              (item) => item.title === '停止作業',
            )?.status,
          { timeout: 15_000 },
        )
        .toBe('waiting_input')
      const stopId =
        (await exports.default.listWorks(workspace.workspaceId)).find(
          (item) => item.title === '停止作業',
        )?.workId ?? ''
      const stopStub = env.AGENTS.getByName(workObjectName(research, stopId))
      const [question] = await exports.default.workDeferredCalls(workspace.workspaceId, stopId)
      if (!question) throw new Error('Missing question')
      const answer = {
        requestId: 'interrupted-answer',
        approvalId: question.approvalId,
        selected: [0],
      }
      for (const action of ['pause', 'stop'] as const) {
        const requestId = `${action}-live`
        await reserveWorkOperation(management, {
          workId: stopId,
          requestId,
          action,
          payloadHash: await sha256Hex(stableArgsJson({ requestId })),
          resultJson: '',
        })
        await runInDurableObject(stopStub, async (_, state) => {
          if (action === 'stop') {
            state.storage.kv.put(
              'work:pendingDecision',
              JSON.stringify({ requestId: answer.requestId, request: answer }),
            )
          }
          await setAlarm(state.storage, 'recovery', Date.now() - 1)
        })
        await evictDurableObject(stopStub)
        await runDurableObjectAlarm(stopStub)
        const status = action === 'pause' ? 'paused' : 'cancelled'
        expect((await getWork(management, stopId))?.status).toBe(status)
        expect((await getWorkOperation(management, stopId, requestId))?.resultJson).toContain(
          status,
        )
        if (action === 'pause') {
          await reserveWorkOperation(management, {
            workId: stopId,
            requestId: answer.requestId,
            action: 'resolve',
            payloadHash: await sha256Hex(stableArgsJson(answer)),
            resultJson: '',
          })
        }
      }
      expect((await getWorkOperation(management, stopId, answer.requestId))?.resultJson).toContain(
        'work_terminal',
      )
      const stopped = await exports.default.stopWork(workspace.workspaceId, stopId, {
        requestId: 'stop-live',
      })
      expect(stopped.status).toBe('cancelled')
      void stopStart.catch(() => undefined)
      expect((await getWork(management, stopId))?.status).toBe('cancelled')
      if (originalSecond !== undefined) vi.mocked(fetch).mockImplementation(originalSecond)
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)

      const baseWork = await getWork(management, workId)
      const failedWorkId = uuidv7()
      const now = Date.now()
      await insertWork(management, {
        workId: failedWorkId,
        workspaceId: workspace.workspaceId,
        sourceAgentId: research,
        sourceMessageId: sent.message.messageId,
        sourceRequestId: 'failed-retry-source',
        assigneeAgentId: research,
        title: '失敗再試行',
        context: '失敗再試行',
        sourceContent: sent.message.content,
        workspaceRevision: baseWork?.workspaceRevision ?? 1,
        memberGeneration: baseWork?.memberGeneration ?? 1,
        inputIds: [],
        status: 'queued',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      await updateWorkStatus(management, failedWorkId, 1, 'failed', now, undefined, 'boom')
      const retried = await exports.default.retryWork(workspace.workspaceId, failedWorkId, {
        requestId: 'retry-live',
      })
      expect(retried.status).toBe('running')
      await expect
        .poll(async () => (await getWork(management, failedWorkId))?.status, { timeout: 20_000 })
        .toBe('completed')

      const crashWorkId = workId
      const stub = env.AGENTS.getByName(workObjectName(research, crashWorkId))
      await runInDurableObject(stub, async (_instance, state) => {
        state.storage.kv.put('work:lastRequestId', 'resume-crash-op')
        state.storage.kv.put(
          'work:lastInput',
          JSON.stringify({
            requestId: 'resume-crash-op',
            content: '復旧メッセージ',
            mode: 'followUp',
            data: { workId: crashWorkId, workspaceId: workspace.workspaceId, operation: 'resume' },
          }),
        )
        await reserveWorkOperation(management, {
          workId: crashWorkId,
          requestId: 'crash-op',
          action: 'resume',
          payloadHash: 'pending',
          resultJson: '',
        })
        await management
          .prepare("UPDATE works SET status = 'running', revision = revision + 1 WHERE work_id = ?")
          .bind(crashWorkId)
          .run()
        await setAlarm(state.storage, 'recovery', Date.now() - 1)
      })
      await evictDurableObject(stub)
      expect(await runDurableObjectAlarm(stub)).toBe(true)
      await expect
        .poll(async () => (await getWork(management, crashWorkId))?.status, { timeout: 20_000 })
        .toBe('completed')
      await runInDurableObject(stub, async (instance) => {
        await instance.alarm()
      })
      expect(bodies.filter((body) => body.includes('復旧メッセージ'))).toHaveLength(1)
    } finally {
      release()
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
    }
  }, 90_000)

  it('denies old work after leave/rejoin or archive, rejects cross-room/stale links, and restores deleted projections', async () => {
    const research = await readyAgent()
    const other = await readyAgent()
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '権限リンク確認',
      instructions: '',
      memberIds: [research, other],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '権限確認を開始',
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
    const work = await exports.default.startWork({
      requestId: 'permission-work',
      workspaceId: workspace.workspaceId,
      sourceMessageId: sent.message.messageId,
      assigneeAgentId: research,
      title: '権限作業',
      context: '権限確認',
    })
    await expect
      .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
      .toBe('completed')
    const workspaceStub = env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId))
    await expect(
      Promise.resolve(
        workspaceStub.workspaceLinkWork({
          workId: work.workId,
          workspaceId: uuidv7(),
          assigneeAgentId: research,
          memberGeneration: 1,
          title: '別室',
          status: 'completed',
          revision: 999,
          updatedAt: Date.now(),
        }),
      ),
    ).rejects.toThrow('workspace_work_link_mismatch')
    await workspaceStub.workspaceLinkWork({
      workId: work.workId,
      workspaceId: workspace.workspaceId,
      assigneeAgentId: research,
      memberGeneration: 1,
      title: '権限作業',
      status: 'completed',
      revision: 10,
      updatedAt: Date.now(),
    })
    await workspaceStub.workspaceLinkWork({
      workId: work.workId,
      workspaceId: workspace.workspaceId,
      assigneeAgentId: research,
      memberGeneration: 1,
      title: '古い投影',
      status: 'failed',
      revision: 5,
      updatedAt: Date.now(),
    })
    expect(
      (await workspaceStub.workspaceWorks()).find((item) => item.workId === work.workId)?.revision,
    ).toBe(10)
    await runInDurableObject(workspaceStub, async (_instance, state) => {
      state.storage.sql.exec('DELETE FROM workspace_work_links WHERE work_id = ?', work.workId)
    })
    expect(
      (await exports.default.listWorks(workspace.workspaceId)).some(
        (item) => item.workId === work.workId,
      ),
    ).toBe(false)
    const before = bodies.length
    await runInDurableObject(
      env.AGENTS.getByName(workObjectName(research, work.workId)),
      async (instance) => {
        await instance.alarm()
      },
    )
    expect(
      (await exports.default.listWorks(workspace.workspaceId)).some(
        (item) => item.workId === work.workId,
      ),
    ).toBe(true)
    expect(bodies.length).toBe(before)
    await exports.default.changeWorkspaceMembers(workspace.workspaceId, {
      requestId: uuidv7(),
      memberIds: [other],
    })
    expect(
      (await exports.default.listWorks(workspace.workspaceId)).some(
        (item) => item.workId === work.workId,
      ),
    ).toBe(false)
    await expect(
      Promise.resolve(exports.default.readWork(workspace.workspaceId, work.workId)),
    ).rejects.toThrow('Unknown work')
    await expect(
      Promise.resolve(
        exports.default.pauseWork(workspace.workspaceId, work.workId, { requestId: 'deny-leave' }),
      ),
    ).rejects.toThrow('work_unauthorized')
    await exports.default.changeWorkspaceMembers(workspace.workspaceId, {
      requestId: uuidv7(),
      memberIds: [research, other],
    })
    expect(
      (await exports.default.listWorks(workspace.workspaceId)).some(
        (item) => item.workId === work.workId,
      ),
    ).toBe(false)
    await expect(
      Promise.resolve(exports.default.readWork(workspace.workspaceId, work.workId)),
    ).rejects.toThrow('Unknown work')
    await exports.default.archiveWorkspace(workspace.workspaceId, { requestId: uuidv7() })
    expect(await exports.default.listWorks(workspace.workspaceId)).toEqual([])
  }, 60_000)

  it('rejects ordinary outbox alerts in work before writing a receipt while DM alerts stay available', async () => {
    const research = await readyAgent()
    await updateSettings(research, { tools: ['current_time', 'send_outbox'] })
    await waitApplied(research)
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: 'アラート拒否',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '通常アラート確認を開始',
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
    let calls = 0
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (body.includes('通常アラート確認を開始')) {
        calls += 1
        if (calls === 1) {
          return toolCallResponse({
            name: 'send_outbox',
            arguments: { summary: '通常アラートのみ' },
          })
        }
      }
      return textResponse('Work answer')
    })
    try {
      const work = await exports.default.startWork({
        requestId: 'alert-work',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: 'アラート作業',
        context: '通常アラート確認',
        allowedTools: ['send_outbox'],
      })
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .not.toBe('running')
      expect(await exports.default.workDeferredCalls(workspace.workspaceId, work.workId)).toEqual(
        [],
      )
    } finally {
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
    }
  }, 60_000)

  it('lets one of two pending approvals continue while keeping the other independent', async () => {
    const research = await readyAgent()
    await updateSettings(research, {
      tools: ['current_time', 'create_artifact', 'send_outbox'],
      toolPolicy: { create_artifact: 'ask' },
    })
    await waitApplied(research)
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '複数承認',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '複数承認を開始',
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
    const workBodies: string[] = []
    let calls = 0
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      workBodies.push(body)
      calls += 1
      if (calls === 1) {
        return toolCallResponse(
          { name: 'create_artifact', arguments: { filename: 'first.txt', content: 'first' } },
          { name: 'create_artifact', arguments: { filename: 'second.txt', content: 'second' } },
        )
      }
      if (calls === 2) return textResponse('First approval continued')
      if (calls === 3) return textResponse('Second approval continued')
      return textResponse('Work answer')
    })
    try {
      const work = await exports.default.startWork({
        requestId: 'two-approvals',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '複数承認作業',
        context: '複数承認',
        allowedTools: ['create_artifact'],
      })
      await expect
        .poll(
          async () =>
            (await exports.default.workDeferredCalls(workspace.workspaceId, work.workId)).length,
          { timeout: 20_000 },
        )
        .toBe(2)
      const pending = await exports.default.workDeferredCalls(workspace.workspaceId, work.workId)
      const first = pending[0]
      const second = pending[1]
      if (first === undefined || second === undefined) throw new Error('Missing approvals')
      await exports.default.resolveWorkApproval(workspace.workspaceId, work.workId, {
        requestId: 'approve-first',
        approvalId: first.approvalId,
        decision: 'approve',
      })
      const stub = env.AGENTS.getByName(workObjectName(research, work.workId))
      await runInDurableObject(stub, async (instance, state) => {
        await setAlarm(state.storage, 'inbox', Date.now() - 1)
        await instance.alarm()
      })
      await expect
        .poll(
          async () =>
            workBodies.some(
              (body) =>
                body.includes('Operator approved deferred tool call') &&
                body.includes(first.approvalId),
            ),
          { timeout: 20_000 },
        )
        .toBe(true)
      await expect
        .poll(
          async () =>
            (await getWork(management, work.workId))?.status === 'waiting_approval' &&
            (await exports.default.workDeferredCalls(workspace.workspaceId, work.workId)).some(
              (call) => call.approvalId === second.approvalId && call.state === 'pending',
            ),
          { timeout: 20_000 },
        )
        .toBe(true)
      const secondDecision = await exports.default.resolveWorkApproval(
        workspace.workspaceId,
        work.workId,
        { requestId: 'approve-second', approvalId: second.approvalId, decision: 'approve' },
      )
      expect(secondDecision.state).toBe('approved')
      await runInDurableObject(stub, async (instance, state) => {
        await setAlarm(state.storage, 'inbox', Date.now() - 1)
        await instance.alarm()
      })
      await expect
        .poll(
          async () =>
            workBodies.some(
              (body) =>
                body.includes('Operator approved deferred tool call') &&
                body.includes(second.approvalId),
            ),
          { timeout: 20_000 },
        )
        .toBe(true)
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .toBe('completed')
    } finally {
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
    }
  }, 60_000)

  it.each([
    'kv-only',
    'reserve-only',
    'decided-not-finished',
    'finished-kv',
    'consumed-before-stop',
  ] as const)(
    'recovers a reserved answer after eviction (%s)',
    async (mode) => {
      const research = await readyAgent()
      await updateSettings(research, { tools: ['current_time', 'send_outbox'] })
      await waitApplied(research)
      const workspace = await exports.default.createWorkspace({
        requestId: uuidv7(),
        name: '回答復旧',
        instructions: '',
        memberIds: [research],
      })
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: uuidv7(),
        content: '回答復旧を開始',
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
      const seen: string[] = []
      let calls = 0
      vi.mocked(fetch).mockImplementation(async (_input, init) => {
        const body = requestBody(init)
        if (isMemoryAgentRequest(body)) return textResponse('')
        seen.push(body)
        calls += 1
        if (calls === 1) {
          return toolCallResponse({
            name: 'send_outbox',
            arguments: {
              summary: 'どちらにしますか？',
              choices: [
                { label: 'A案', detail: 'Aを選ぶ' },
                { label: 'B案', detail: 'Bを選ぶ' },
              ],
            },
          })
        }
        return textResponse('回答を反映しました')
      })
      try {
        const work = await exports.default.startWork({
          requestId: 'recover-answer-work',
          workspaceId: workspace.workspaceId,
          sourceMessageId: sent.message.messageId,
          assigneeAgentId: research,
          title: '回答復旧作業',
          context: '回答復旧',
          allowedTools: ['send_outbox'],
        })
        await expect
          .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
          .toBe('waiting_input')
        const pending = await exports.default.workDeferredCalls(workspace.workspaceId, work.workId)
        const call = pending[0]
        if (call === undefined) throw new Error('Missing question')
        const request = {
          requestId: 'recover-answer-op',
          approvalId: call.approvalId,
          selected: [0],
        }
        const payloadHash = await sha256Hex(stableArgsJson(request))
        if (mode !== 'kv-only') {
          await reserveWorkOperation(management, {
            workId: work.workId,
            requestId: request.requestId,
            action: 'resolve',
            payloadHash,
            resultJson: '',
          })
          if (mode === 'finished-kv') {
            await finishWorkOperation(
              management,
              work.workId,
              request.requestId,
              JSON.stringify({ approvalId: call.approvalId, state: 'approved' }),
            )
          }
        }
        const stub = env.AGENTS.getByName(workObjectName(research, work.workId))
        await runInDurableObject(stub, async (_instance, state) => {
          state.storage.kv.put(
            'work:pendingDecision',
            JSON.stringify({ requestId: request.requestId, request }),
          )
          state.storage.kv.put('work:lastRequestId', 'old-request')
          if (mode === 'consumed-before-stop') {
            state.storage.sql.exec(
              "UPDATE kodama_deferred_calls SET state = 'consumed', decided_at = ? WHERE approval_id = ?",
              Date.now(),
              call.approvalId,
            )
            const requestId = 'recover-stop'
            await reserveWorkOperation(management, {
              workId: work.workId,
              requestId,
              action: 'stop',
              payloadHash: await sha256Hex(stableArgsJson({ requestId })),
              resultJson: '',
            })
          }
          if (mode === 'decided-not-finished') {
            state.storage.sql
              .exec(
                "UPDATE kodama_deferred_calls SET state = 'approved', decided_at = ? WHERE approval_id = ?",
                Date.now(),
                call.approvalId,
              )
              .toArray()
          }
          await setAlarm(state.storage, 'recovery', Date.now() - 1)
        })
        await evictDurableObject(stub)
        expect(await runDurableObjectAlarm(stub)).toBe(true)
        if (mode === 'kv-only' || mode === 'reserve-only') {
          await expect
            .poll(async () => seen.some((body) => body.includes('A案')), { timeout: 20_000 })
            .toBe(true)
          await expect
            .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
            .toBe('completed')
          const before = seen.filter((body) => body.includes('A案')).length
          await runInDurableObject(stub, async (instance) => {
            await instance.alarm()
          })
          expect(seen.filter((body) => body.includes('A案')).length).toBe(before)
          expect(before).toBe(1)
          expect(
            (await exports.default.workDeferredCalls(workspace.workspaceId, work.workId))[0]?.state,
          ).toBe('consumed')
        } else {
          await expect
            .poll(
              async () => {
                const raw = await runInDurableObject(stub, (_instance, state) =>
                  state.storage.kv.get<string>('work:pendingDecision'),
                )
                return raw === undefined
              },
              { timeout: 20_000 },
            )
            .toBe(true)
          const operation = await getWorkOperation(management, work.workId, request.requestId)
          expect(operation?.resultJson).toContain('approved')
          if (mode === 'consumed-before-stop') {
            expect((await getWork(management, work.workId))?.status).toBe('cancelled')
            expect(
              (await exports.default.answerWork(workspace.workspaceId, work.workId, request)).state,
            ).toBe('approved')
            expect(calls).toBe(1)
          }
        }
      } finally {
        if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
      }
    },
    60_000,
  )

  it('reconciles an expired question into failed work that can be retried', async () => {
    const research = await readyAgent()
    await updateSettings(research, { tools: ['current_time', 'send_outbox'] })
    await waitApplied(research)
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '期限切れ',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '期限切れ確認を開始',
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
    let calls = 0
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      calls += 1
      if (calls === 1) {
        return toolCallResponse({
          name: 'send_outbox',
          arguments: {
            summary: '期限切れの質問',
            choices: [{ label: '選択肢', detail: '選択する' }],
          },
        })
      }
      return textResponse('再試行が完了しました')
    })
    try {
      const work = await exports.default.startWork({
        requestId: 'expire-work',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '期限切れ作業',
        context: '期限切れ確認',
        allowedTools: ['send_outbox'],
      })
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .toBe('waiting_input')
      const stub = env.AGENTS.getByName(workObjectName(research, work.workId))
      await runInDurableObject(stub, async (_instance, state) => {
        state.storage.sql
          .exec('UPDATE kodama_deferred_calls SET expires_at = ?', Date.now() - 1000)
          .toArray()
        await setAlarm(state.storage, 'recovery', Date.now() - 1)
      })
      await runInDurableObject(stub, async (instance) => {
        await instance.alarm()
      })
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .toBe('failed')
      expect((await getWork(management, work.workId))?.error).toBe('work_deferred_expired')
      await exports.default.retryWork(workspace.workspaceId, work.workId, {
        requestId: 'retry-expired',
      })
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .toBe('completed')
    } finally {
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
    }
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

  it('keeps paused work paused when an answered continuation is aborted and resumes once', async () => {
    const research = await readyAgent()
    await updateSettings(research, { tools: ['current_time', 'send_outbox'] })
    await waitApplied(research)
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '中断継続',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '中断継続を開始',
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
    const seen: string[] = []
    let calls = 0
    let secondStarted = () => {}
    const secondReady = new Promise<void>((resolve) => {
      secondStarted = resolve
    })
    let aborted = false
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      seen.push(body)
      calls += 1
      if (calls === 1) {
        return toolCallResponse({
          name: 'send_outbox',
          arguments: {
            summary: '中断する質問',
            choices: [
              { label: 'A案', detail: 'Aを選ぶ' },
              { label: 'B案', detail: 'Bを選ぶ' },
            ],
          },
        })
      }
      if (calls === 2) {
        secondStarted()
        const signal = init?.signal ?? (_input instanceof Request ? _input.signal : undefined)
        return new Promise((_resolve, reject) => {
          if (signal?.aborted) {
            aborted = true
            reject(new DOMException('Aborted', 'AbortError'))
            return
          }
          signal?.addEventListener('abort', () => {
            aborted = true
            reject(new DOMException('Aborted', 'AbortError'))
          })
        })
      }
      return textResponse('再開後に完了')
    })
    try {
      const work = await exports.default.startWork({
        requestId: 'pause-continuation-work',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '中断継続作業',
        context: '中断継続',
        allowedTools: ['send_outbox'],
      })
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .toBe('waiting_input')
      const pending = await exports.default.workDeferredCalls(workspace.workspaceId, work.workId)
      const approvalId = pending[0]?.approvalId
      if (approvalId === undefined) throw new Error('Missing question')
      await exports.default.answerWork(workspace.workspaceId, work.workId, {
        requestId: 'answer-pause-continuation',
        approvalId,
        selected: [0],
      })
      await secondReady
      const paused = await exports.default.pauseWork(workspace.workspaceId, work.workId, {
        requestId: 'pause-continuation',
      })
      expect(paused.status).toBe('paused')
      const pausedProgress = await exports.default.workProgress(workspace.workspaceId, work.workId)
      expect(pausedProgress.status).toBe('paused')
      expect(pausedProgress.history.length).toBeGreaterThan(0)
      await management
        .prepare("UPDATE agents SET status = 'paused' WHERE agent_id = ?")
        .bind(research)
        .run()
      const pausedAgentProgress = await exports.default.workProgress(
        workspace.workspaceId,
        work.workId,
      )
      expect(pausedAgentProgress.history.length).toBeGreaterThan(0)
      await management
        .prepare("UPDATE agents SET status = 'active' WHERE agent_id = ?")
        .bind(research)
        .run()
      await expect.poll(() => aborted, { timeout: 10_000 }).toBe(true)
      const stub = env.AGENTS.getByName(workObjectName(research, work.workId))
      await runDurableObjectAlarm(stub)
      expect((await getWork(management, work.workId))?.status).toBe('paused')
      await exports.default.resumeWork(workspace.workspaceId, work.workId, {
        requestId: 'resume-continuation',
      })
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .toBe('completed')
      expect(calls).toBe(3)
      expect(
        (await exports.default.workDeferredCalls(workspace.workspaceId, work.workId))[0]?.state,
      ).toBe('consumed')
    } finally {
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
    }
  }, 60_000)

  it('keeps a pending sibling actionable when one approval expires', async () => {
    const research = await readyAgent()
    await updateSettings(research, {
      tools: ['current_time', 'create_artifact'],
      toolPolicy: { create_artifact: 'ask' },
    })
    await waitApplied(research)
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '期限切れ兄弟',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '兄弟承認を開始',
    })
    const original = vi.mocked(fetch).getMockImplementation()
    let calls = 0
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (!body.includes('Work: 兄弟承認作業')) return textResponse('Understood')
      calls += 1
      if (calls === 1) {
        return toolCallResponse(
          { name: 'create_artifact', arguments: { filename: 'one.txt', content: 'one' } },
          { name: 'create_artifact', arguments: { filename: 'two.txt', content: 'two' } },
        )
      }
      if (calls === 2) return textResponse('Second approval continued')
      return textResponse('Work answer')
    })
    try {
      const work = await exports.default.startWork({
        requestId: 'expired-sibling-work',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '兄弟承認作業',
        context: '兄弟承認',
        allowedTools: ['create_artifact'],
      })
      await expect
        .poll(
          async () =>
            (await exports.default.workDeferredCalls(workspace.workspaceId, work.workId)).length,
          { timeout: 20_000 },
        )
        .toBe(2)
      const pending = await exports.default.workDeferredCalls(workspace.workspaceId, work.workId)
      const first = pending[0]
      const second = pending[1]
      if (first === undefined || second === undefined) throw new Error('Missing approvals')
      const stub = env.AGENTS.getByName(workObjectName(research, work.workId))
      await runInDurableObject(stub, async (_instance, state) => {
        state.storage.sql
          .exec(
            'UPDATE kodama_deferred_calls SET expires_at = ? WHERE approval_id = ?',
            Date.now() - 1,
            first.approvalId,
          )
          .toArray()
      })
      await expect(
        Promise.resolve(
          exports.default.resolveWorkApproval(workspace.workspaceId, work.workId, {
            requestId: 'expire-first',
            approvalId: first.approvalId,
            decision: 'approve',
          }),
        ),
      ).rejects.toThrow('approval_expired')
      expect((await getWork(management, work.workId))?.status).toBe('waiting_approval')
      const remaining = await exports.default.workDeferredCalls(workspace.workspaceId, work.workId)
      expect(
        remaining.some((call) => call.approvalId === second.approvalId && call.state === 'pending'),
      ).toBe(true)
      const decision = await exports.default.resolveWorkApproval(
        workspace.workspaceId,
        work.workId,
        {
          requestId: 'approve-second-after-expiry',
          approvalId: second.approvalId,
          decision: 'approve',
        },
      )
      expect(decision.state).toBe('approved')
      await runInDurableObject(stub, async (instance, state) => {
        await setAlarm(state.storage, 'inbox', Date.now() - 1)
        await instance.alarm()
      })
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .toBe('completed')
    } finally {
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
    }
  }, 90_000)

  it('terminates expired pending decisions without a D1 receipt', async () => {
    const research = await readyAgent()
    await updateSettings(research, { tools: ['current_time', 'send_outbox'] })
    await waitApplied(research)
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '期限切れ決定',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '期限切れ決定を開始',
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
    let calls = 0
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      calls += 1
      if (calls === 1) {
        return toolCallResponse({
          name: 'send_outbox',
          arguments: {
            summary: '期限切れの質問',
            choices: [
              { label: 'A案', detail: 'Aを選ぶ' },
              { label: 'B案', detail: 'Bを選ぶ' },
            ],
          },
        })
      }
      return textResponse('完了')
    })
    try {
      const work = await exports.default.startWork({
        requestId: 'expired-decision-work',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '期限切れ決定作業',
        context: '期限切れ決定',
        allowedTools: ['send_outbox'],
      })
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .toBe('waiting_input')
      const pending = await exports.default.workDeferredCalls(workspace.workspaceId, work.workId)
      const call = pending[0]
      if (call === undefined) throw new Error('Missing question')
      const request = {
        requestId: 'expired-decision-op',
        approvalId: call.approvalId,
        selected: [0],
      }
      const stub = env.AGENTS.getByName(workObjectName(research, work.workId))
      await runInDurableObject(stub, async (_instance, state) => {
        state.storage.sql
          .exec(
            'UPDATE kodama_deferred_calls SET expires_at = ? WHERE approval_id = ?',
            Date.now() - 1,
            call.approvalId,
          )
          .toArray()
      })
      await expect(
        Promise.resolve(
          exports.default.answerWork(workspace.workspaceId, work.workId, {
            requestId: 'stale-decision-op',
            approvalId: call.approvalId,
            selected: [0],
          }),
        ),
      ).rejects.toThrow('approval_expired')
      expect((await getWork(management, work.workId))?.status).toBe('waiting_input')
      await runInDurableObject(stub, async (_instance, state) => {
        state.storage.kv.put(
          'work:pendingDecision',
          JSON.stringify({ requestId: request.requestId, request }),
        )
        state.storage.kv.put('work:resuming', true)
        await setAlarm(state.storage, 'recovery', Date.now() - 1)
      })
      await runDurableObjectAlarm(stub)
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .toBe('failed')
      expect((await getWork(management, work.workId))?.error).toBe('work_deferred_expired')
      const remaining = await runInDurableObject(stub, (_instance, state) => ({
        pending: state.storage.kv.get<string>('work:pendingDecision'),
        resuming: state.storage.kv.get<boolean>('work:resuming'),
      }))
      expect(remaining).toEqual({ pending: undefined, resuming: undefined })
    } finally {
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
    }
  }, 60_000)

  it('retries workspace invalidation after a transient failure', async () => {
    const research = await readyAgent()
    await updateSettings(research, { tools: ['current_time', 'send_outbox'] })
    await waitApplied(research)
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '無効化再試行',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '無効化再試行を開始',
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
    let workCalls = 0
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      if (!body.includes('Work: 無効化再試行')) return textResponse('Understood')
      workCalls += 1
      if (workCalls === 1) {
        return toolCallResponse({
          name: 'send_outbox',
          arguments: {
            summary: '確認しますか？',
            choices: [
              { label: 'はい', detail: '進める' },
              { label: 'いいえ', detail: '止める' },
            ],
          },
        })
      }
      return textResponse('完了しました')
    })
    try {
      const work = await exports.default.startWork({
        requestId: 'invalidate-work',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '無効化再試行',
        context: '確認',
        allowedTools: ['send_outbox'],
      })
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .toBe('waiting_input')
      const spy = vi
        .spyOn(WorkspaceObject.prototype, 'workspaceInvalidateWork')
        .mockRejectedValueOnce(new Error('transient'))
      await exports.default.followUpWork(workspace.workspaceId, work.workId, {
        requestId: 'invalidate-followup',
        content: '続けて',
        mode: 'followUp',
      })
      await expect
        .poll(async () => spy.mock.calls.length, { timeout: 20_000 })
        .toBeGreaterThanOrEqual(2)
      const pending = await runInDurableObject(
        env.AGENTS.getByName(workObjectName(research, work.workId)),
        (_instance, state) => state.storage.kv.get<boolean>('work:invalidatePending'),
      )
      expect(pending).toBeUndefined()
      spy.mockRestore()
    } finally {
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
    }
  }, 60_000)

  it('recovers startup idle checks after eviction without awaiting the opening harness', async () => {
    const research = await readyAgent()
    await updateSettings(research, { tools: ['current_time', 'send_outbox'] })
    await waitApplied(research)
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '起動回復',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '起動回復を開始',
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
      bodies.push(body)
      if (body.includes('起動回復を開始'))
        return toolCallResponse({
          name: 'send_outbox',
          arguments: {
            summary: '起動回復の確認ですか？',
            choices: [{ label: 'はい', detail: '進める' }],
          },
        })
      return textResponse('Work answer')
    })
    try {
      const work = await exports.default.startWork({
        requestId: 'startup-recovery-work',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '起動回復作業',
        context: '起動回復',
        allowedTools: ['send_outbox'],
      })
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .toBe('waiting_input')
      await management
        .prepare("UPDATE works SET status = 'running', revision = revision + 1 WHERE work_id = ?")
        .bind(work.workId)
        .run()
      const stub = env.AGENTS.getByName(workObjectName(research, work.workId))
      await evictDurableObject(stub)
      const calls = await exports.default.workDeferredCalls(workspace.workspaceId, work.workId)
      expect(calls).toHaveLength(1)
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .toBe('waiting_input')
    } finally {
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
    }
  }, 60_000)

  it('recovers a pending follow-up before returning to an unanswered question', async () => {
    const research = await readyAgent()
    await updateSettings(research, { tools: ['current_time', 'send_outbox'] })
    await waitApplied(research)
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '追加入力回復',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: '追加入力回復を開始',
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
    let started = false
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      bodies.push(body)
      if (!started && body.includes('追加入力回復を開始')) {
        started = true
        return toolCallResponse({
          name: 'send_outbox',
          arguments: {
            summary: '追加入力の確認ですか？',
            choices: [{ label: 'はい', detail: '進める' }],
          },
        })
      }
      return textResponse('追加入力を受け取りました')
    })
    try {
      const work = await exports.default.startWork({
        requestId: 'followup-recovery-work',
        workspaceId: workspace.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '追加入力回復作業',
        context: '追加入力回復',
        allowedTools: ['send_outbox'],
      })
      await expect
        .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
        .toBe('waiting_input')
      const requestId = 'follow-op-1'
      await management
        .prepare("UPDATE works SET status = 'running', revision = revision + 1 WHERE work_id = ?")
        .bind(work.workId)
        .run()
      await reserveWorkOperation(management, {
        workId: work.workId,
        requestId,
        action: 'followup',
        payloadHash: 'followup-pending',
        resultJson: '',
      })
      const stub = env.AGENTS.getByName(workObjectName(research, work.workId))
      await runInDurableObject(stub, async (_instance, state) => {
        state.storage.kv.put('work:lastRequestId', requestId)
        state.storage.kv.put(
          'work:lastInput',
          JSON.stringify({
            requestId,
            content: '割り込み追加指示です',
            mode: 'followUp',
            data: {
              workId: work.workId,
              workspaceId: workspace.workspaceId,
              operation: 'followUp',
            },
          }),
        )
        await setAlarm(state.storage, 'recovery', Date.now() - 1)
      })
      await runDurableObjectAlarm(stub)
      await expect
        .poll(async () => bodies.some((body) => body.includes('割り込み追加指示です')), {
          timeout: 20_000,
        })
        .toBe(true)
      await expect
        .poll(
          async () => (await getWorkOperation(management, work.workId, requestId))?.resultJson,
          {
            timeout: 20_000,
          },
        )
        .not.toBe('')
    } finally {
      if (original !== undefined) vi.mocked(fetch).mockImplementation(original)
    }
  }, 90_000)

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
