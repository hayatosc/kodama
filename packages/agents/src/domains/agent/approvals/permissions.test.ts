import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import * as bundler from '@cloudflare/worker-bundler'
import { describe, expect, it, vi } from 'vite-plus/test'
import { createAgentModels } from '../../model-catalog/models.ts'
import { MCP_PROTOCOL } from '../../mcp/connection/transport.ts'
import { putMcpBearer } from '../../mcp/authorization/vault.ts'
import * as catalog from '../../mcp/registration/catalog.ts'
import { registerMcpCatalog } from '../../mcp/registration/catalog.ts'
import { manageMcp } from '../../mcp/registration/operations.ts'
import { discoverMcp } from '../../mcp/registration/servers.ts'
import { uuidv7 } from '../../../shared/uuid.ts'
import { management, newAgentId, updateSettings } from '../../../testing/management.ts'
import { holdAlarms, wakeInbox } from '../../../testing/inbox.ts'
import {
  isSummaryRequest,
  requestBody,
  textResponse,
  toolCallResponse,
  toolOutputs,
} from '../../../testing/model.ts'
import {
  compactedAgent,
  COMPACT_AFTER_TURN_7,
  headOf,
  mockModel,
} from '../../../testing/conversation.ts'
import {
  readEvents,
  useMockModel,
  waitForAssistantText,
  waitForAnswer,
} from '../../../testing/rpc.ts'
import {
  insertDeferredCallRaw,
  listAllDeferredCalls,
  listAllEventInbox,
} from '../../../testing/test-db.ts'
import { obj, str } from '@earendil-works/pi-schema'
import {
  defineExtension,
  defineTool,
  Harness,
  type ToolExecutionApi,
} from '@earendil-works/pi-durable'
import { openDurableObjectSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/cloudflare'
import { BACKGROUND_CONTEXT, type Context, withAbortSignal } from '@earendil-works/chord/context'
import { createAgentOptions } from '../config.ts'
import { defaultAgentSettings } from '../../registry/config.ts'
import { testCredentialStore } from '../../../testing/credentials.ts'
import { getDeferredCall, invalidateMcpDeferredCalls } from '../../object-storage/approvals.ts'
import { retainInbox, settleInboxEvents, INBOX_RETENTION_MS } from '../../object-storage/inbox.ts'
import { parseRequestId } from '../../../protocol/validation/common.ts'
import { openLocalDb } from '../../object-storage/db.ts'
import {
  getReservation,
  insertReservation,
  cancelReservation,
} from '../../object-storage/scheduled-tasks.ts'
import { createOutboxTool } from '../../capabilities/outbox.ts'
import { readSnapshot } from '../runtime/events.ts'
import { enqueueOutboxNotification } from '../chat/notifications.ts'
import { processOutbox, sendAgentOutbox } from '../chat/outbox.ts'
import { retainNotifications } from '../chat/notifications.ts'
import { EXTENSION_RETENTION_MS } from '../../../protocol/maintenance.ts'
import { reserveContact } from '../../object-storage/contacts.ts'
import { classifyToolRisk, wrapToolWithPermissions, type PermissionDeps } from './permissions.ts'
import { stableArgsJson } from '../../../shared/stable-args-json.ts'

useMockModel()
holdAlarms()

async function permissionProbe(
  agentId: string,
  state: DurableObjectState,
  probe: (api: ToolExecutionApi, context: Context) => Promise<void>,
) {
  vi.mocked(fetch)
    .mockImplementationOnce(async () => toolCallResponse({ name: 'perm_probe', arguments: {} }))
    .mockImplementationOnce(async () => textResponse('Probe complete.'))
  const extension = defineExtension({
    name: 'perm-probe',
    tools: [
      defineTool({
        name: 'perm_probe',
        description: 'Invoke permission wrapper with a real ToolExecutionApi',
        parameters: obj({}),
        execute: async (_, api, context) => {
          await probe(api, context)
          return { output: [{ type: 'text', text: 'probed' }] }
        },
      }),
    ],
  })
  const options = createAgentOptions(
    env,
    [extension],
    undefined,
    await testCredentialStore(agentId),
  )
  const storage = await openDurableObjectSqliteStorage(state.storage)
  const harness = await Harness.open(storage, options, BACKGROUND_CONTEXT)
  try {
    const root = await harness.root(BACKGROUND_CONTEXT)
    const submission = await root.submit(
      { type: 'input', requestId: 'probe-run', content: 'Run permission probe' },
      BACKGROUND_CONTEXT,
    )
    await submission.wait(BACKGROUND_CONTEXT)
  } finally {
    await harness.close(BACKGROUND_CONTEXT)
  }
}

describe('tool permissions and deferred approvals', () => {
  it.each(['return 9345', 'throw new Error("program_failed")'])(
    'keeps a one-shot approval through compilation failure and consumes it on dispatch (%s)',
    async (statement) => {
      const id = await newAgentId()
      await updateSettings(id, {
        tools: ['execute_code'],
        toolPolicy: { execute_code: 'ask' },
        memoryPolicy: { remember: false, extract: false },
      })
      const call = async () =>
        toolCallResponse({
          name: 'execute_code',
          arguments: { code: `export default () => { ${statement} }` },
        })
      vi.mocked(fetch).mockImplementationOnce(call)
      await exports.default.sendMessage(id, { requestId: 'code', content: 'Run the program.' })
      await waitForAnswer(id, 'code')
      const [pending] = await exports.default.deferredCalls(id)
      if (!pending) throw new Error('Missing code approval')
      using compile = vi
        .spyOn(bundler, 'createWorker')
        .mockRejectedValueOnce(new Error('compile_failed'))
      vi.mocked(fetch)
        .mockImplementationOnce(call)
        .mockImplementationOnce(async () => textResponse('Compilation failed.'))
      await exports.default.resolveDeferredCall(id, {
        approvalId: pending.approvalId,
        decision: 'approve',
        scope: 'once',
      })
      await wakeInbox(id)
      await waitForAssistantText(id, 'Compilation failed.')
      expect(compile).toHaveBeenCalledOnce()
      expect(await exports.default.deferredCalls(id)).toMatchObject([{ state: 'approved' }])
      vi.mocked(fetch).mockImplementationOnce(call)
      await exports.default.sendMessage(id, {
        requestId: 'retry-code',
        content: 'Retry the program.',
      })
      await waitForAnswer(id, 'retry-code')
      expect(compile).toHaveBeenCalledTimes(2)
      const result = toolOutputs(requestBody(vi.mocked(fetch).mock.calls.at(-1)?.[1])).at(-1)
      expect(result).toContain(statement.startsWith('return') ? '9345' : 'program_failed')
      expect(await exports.default.deferredCalls(id)).toMatchObject([{ state: 'consumed' }])
      vi.mocked(fetch).mockImplementationOnce(call)
      await exports.default.sendMessage(id, { requestId: 'again-code', content: 'Run once more.' })
      await waitForAnswer(id, 'again-code')
      expect((await exports.default.deferredCalls(id)).map((row) => row.state).sort()).toEqual([
        'consumed',
        'pending',
      ])
    },
  )

  it.each(['allowed', 'pending', 'approved'] as const)(
    'cancels a call in the %s state at the permission gate without changing approvals or starting work',
    async (phase) => {
      const id = await newAgentId()
      await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
        const db = await openLocalDb(state.storage)
        const controller = new AbortController()
        const now = Date.now()
        if (phase === 'approved')
          insertDeferredCallRaw(db.sql, {
            approvalId: uuidv7(),
            toolName: 'create_artifact',
            toolDigest: null,
            argumentsJson: '{}',
            reason: 'Ask gate',
            sourceTask: 'earlier',
            state: 'approved',
            createdAt: now,
            expiresAt: now + 60_000,
            decidedAt: now,
          })
        const before = listAllDeferredCalls(db.sql)
        const execute = vi.fn(async () => ({ output: [{ type: 'text' as const, text: 'ok' }] }))
        let reads = 0
        const tool = wrapToolWithPermissions(
          { name: 'create_artifact', description: 'Create', parameters: obj({}), execute },
          {
            local: async () => db,
            settings: async () => {
              if (++reads === 2 && phase !== 'pending') controller.abort()
              return {
                ...defaultAgentSettings(env),
                tools: ['create_artifact'],
                toolPolicy: { create_artifact: phase === 'allowed' ? 'allow' : 'ask' },
              }
            },
            serialize: async (operation) => {
              if (phase === 'pending') controller.abort()
              return operation()
            },
          },
        )
        let failure: unknown
        await permissionProbe(id, state, async (api, context) => {
          try {
            await tool.execute({}, api, withAbortSignal(controller.signal, context))
          } catch (error) {
            failure = error
          }
        })
        expect(controller.signal.aborted).toBe(true)
        expect(execute).not.toHaveBeenCalled()
        expect(listAllDeferredCalls(db.sql)).toEqual(before)
        expect(failure).toMatchObject({ name: 'AbortError' })
      })
    },
  )
  it('keeps approval resumes separate from public events and never redelivers retained decisions', async () => {
    const id = await newAgentId()
    await runInDurableObject(env.AGENTS.getByName(id), async (agent, state) => {
      const local = await openLocalDb(state.storage)
      const now = Date.now()
      const approvalId = uuidv7()
      const legacyId = uuidv7()
      for (const key of [approvalId, legacyId]) {
        insertDeferredCallRaw(local.sql, {
          approvalId: key,
          toolName: 'create_artifact',
          argumentsJson: '{}',
          reason: 'Ask',
          sourceTask: key,
          state: key === legacyId ? 'denied' : 'pending',
          createdAt: now,
          expiresAt: now + 60_000,
          decidedAt: key === legacyId ? now : null,
        })
      }
      const external = await agent.ingestEvent({
        requestId: `approval-${approvalId}-deny`,
        source: 'webhook',
        content: 'Unrelated update',
      })
      const decision = { approvalId, decision: 'deny' } as const
      const first = await agent.resolveDeferredCall(decision)
      expect(first.resumeEventId).not.toBe(external.eventId)
      const resume = listAllEventInbox(local.sql).find((row) => row.id === first.resumeEventId)
      if (!resume) throw new Error('Missing approval event')
      expect(resume.source).toBe('approval')
      expect(() => parseRequestId(resume.requestId)).toThrow()
      settleInboxEvents(local, [resume.id], now)
      retainInbox(local, now + INBOX_RETENTION_MS)
      for (const key of [approvalId, legacyId]) {
        expect(await agent.resolveDeferredCall({ ...decision, approvalId: key })).toEqual({
          approvalId: key,
          state: 'denied',
        })
      }
      expect(listAllEventInbox(local.sql).map((row) => row.id)).toEqual([external.eventId])
    })
  })

  it('pages all pending approvals independently of newer settled decisions', async () => {
    const id = await newAgentId()
    const expected = await runInDurableObject(env.AGENTS.getByName(id), async (_agent, state) => {
      const local = await openLocalDb(state.storage)
      const now = Date.now()
      const pending: string[] = []
      for (let i = 0; i < 52; i++) {
        const approvalId = uuidv7()
        if (i < 2) pending.push(approvalId)
        insertDeferredCallRaw(local.sql, {
          approvalId,
          toolName: 'create_artifact',
          argumentsJson: '{}',
          reason: 'Ask',
          sourceTask: `source-${i}`,
          state: i < 2 ? 'pending' : 'denied',
          createdAt: now + i,
          expiresAt: now + 60_000,
        })
      }
      return pending.toSorted()
    })
    expect((await exports.default.deferredCalls(id)).every((call) => call.state === 'denied')).toBe(
      true,
    )
    const first = await exports.default.pendingApprovals(id, { limit: 1 })
    expect(first.calls.map((call) => call.approvalId)).toEqual(expected.slice(0, 1))
    expect(first.decisions).toHaveLength(50)
    expect(first.decisions.every(({ state }) => state === 'denied')).toBe(true)
    expect(first.nextCursor).toBe(expected[0])
    const second = await exports.default.pendingApprovals(id, {
      limit: 1,
      cursor: first.nextCursor,
    })
    expect(second.calls.map((call) => call.approvalId)).toEqual(expected.slice(1))
    expect(second.nextCursor).toBeUndefined()
  })

  it('classifies tool risk and canonicalizes JSON arguments deterministically', () => {
    expect(classifyToolRisk('current_time', {})).toBe('low')
    expect(classifyToolRisk('web_search', { query: 'status' })).toBe('low')
    expect(classifyToolRisk('task_write', { slug: 'a' })).toBe('low')
    expect(classifyToolRisk('send_outbox', { summary: 'alert' })).toBe('low')
    expect(classifyToolRisk('skill_read', { name: 'ops' })).toBe('low')

    expect(classifyToolRisk('execute_code', { code: '1+1' })).toBe('low')
    expect(classifyToolRisk('create_artifact', { filename: 'a.txt', content: 'hi' })).toBe('low')
    expect(classifyToolRisk('delete_artifact', { artifactId: '1' })).toBe('high')
    expect(classifyToolRisk('contact_agent', { target: 'peer', message: 'hi' })).toBe('low')
    for (const name of ['schedule_task', 'update_scheduled_task', 'cancel_scheduled_task'])
      expect(classifyToolRisk(name, {})).toBe('low')
    for (const name of ['create_agent', 'mcp_registration'])
      expect(classifyToolRisk(name, {})).toBe('high')

    expect(classifyToolRisk('mcp_aaa_bbb', {}, true)).toBe('low')
    expect(classifyToolRisk('mcp_aaa_bbb', {}, false)).toBe('high')
    expect(classifyToolRisk('mcp_aaa_bbb', {})).toBe('high')
    expect(classifyToolRisk('unknown_future_tool', {})).toBe('high')

    expect(stableArgsJson({ b: 2, a: { y: 2, x: 1, z: undefined } })).toBe(
      stableArgsJson({ a: { x: 1, y: 2 }, b: 2 }),
    )
    const protoPayload: unknown = JSON.parse('{"__proto__":{"mode":"write"}}')
    expect(stableArgsJson(protoPayload)).toBe('{"__proto__":{"mode":"write"}}')
    expect(stableArgsJson(protoPayload)).not.toBe(stableArgsJson({}))
  })

  it.each(['approve', 'deny'] as const)(
    'resumes siblings once in reverse order with a second %s decision',
    async (decision) => {
      const id = await newAgentId()
      await updateSettings(id, {
        tools: ['create_artifact'],
        toolPolicy: { create_artifact: 'ask' },
      })
      const save = (filename: string) => ({
        name: 'create_artifact',
        arguments: { filename, content: 'note' },
      })
      const first = save('one.txt')
      const second = save('two.txt')
      vi.mocked(fetch).mockImplementationOnce(async () => toolCallResponse(first, second))
      await exports.default.sendMessage(id, { requestId: 'siblings', content: 'Save both notes' })
      await waitForAnswer(id, 'siblings')
      const [a, b] = await exports.default.deferredCalls(id)
      if (!a || !b) throw new Error('Expected two requests')
      await exports.default.resolveDeferredCall(id, {
        approvalId: a.approvalId,
        decision: 'approve',
      })
      const before = vi.mocked(fetch).mock.calls.length
      await wakeInbox(id)
      expect(vi.mocked(fetch).mock.calls).toHaveLength(before)
      vi.mocked(fetch)
        .mockImplementationOnce(async (_input, init) => {
          expect(requestBody(init)).toContain('one.txt')
          expect(requestBody(init)).toContain('two.txt')
          return toolCallResponse(second, first)
        })
        .mockImplementationOnce(async () => textResponse('Decisions handled'))
      await exports.default.resolveDeferredCall(id, { approvalId: b.approvalId, decision })
      await wakeInbox(id)
      await waitForAssistantText(id, 'Decisions handled')
      await wakeInbox(id)
      expect(vi.mocked(fetch).mock.calls).toHaveLength(before + 2)
      expect((await exports.default.deferredCalls(id)).map((row) => row.state)).toEqual([
        'consumed',
        decision === 'approve' ? 'consumed' : 'denied',
      ])
      using artifacts = await exports.default.listArtifacts(id, {})
      expect(artifacts).toHaveLength(decision === 'approve' ? 2 : 1)
    },
  )

  it('defers ask-gated calls non-blockingly, keeps Q&A responsive, and consumes approval once', async () => {
    const id = await newAgentId()
    await updateSettings(id, {
      memoryPolicy: { remember: true, extract: false },
      tools: ['current_time', 'create_artifact', 'list_artifacts'],
      toolPolicy: { create_artifact: 'ask' },
    })

    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'create_artifact',
        arguments: { filename: 'note.txt', content: 'approved payload' },
      }),
    )

    await exports.default.sendMessage(id, {
      requestId: 'req-create',
      content: 'Save note.txt with approved payload.',
    })
    await waitForAnswer(id, 'req-create')

    using initialArtifacts = await exports.default.listArtifacts(id, {})
    expect(initialArtifacts).toHaveLength(0)

    const listed = await exports.default.deferredCalls(id)
    expect(listed).toHaveLength(1)
    const pending = listed[0]
    if (!pending) throw new Error('Expected pending deferred call')
    expect(pending.state).toBe('pending')
    expect(pending.toolName).toBe('create_artifact')
    using report = await exports.default.diagnostics(id)
    expect(report.events.filter((step) => step.message === 'chat.model.started')).toHaveLength(1)
    expect(report.submissions).toMatchObject([
      { status: 'done', pendingApprovals: 1, failureSeqs: [] },
    ])
    expect(report.events.find((step) => step.message === 'chat.deferred')).toMatchObject({
      state: 'pending',
      approvalId: pending.approvalId,
    })
    expect(JSON.stringify(report)).not.toContain('approved payload')

    using attn = await exports.default.attention(id)
    expect(attn).toContainEqual({
      source: 'approval',
      id: pending.approvalId,
      reason: pending.reason,
      lastProgressAt: pending.createdAt,
      actions: ['approve', 'deny'],
      toolName: 'create_artifact',
    })

    using notices = await exports.default.notifications(id, {})
    expect(notices.notifications).toContainEqual(
      expect.objectContaining({
        source: 'approval',
        sourceId: pending.approvalId,
        toolName: 'create_artifact',
      }),
    )
    expect(await exports.default.unreadNotificationCount(id)).toBe(1)
    await exports.default.markAllNotificationsRead(id)
    expect(await exports.default.unreadNotificationCount(id)).toBe(0)

    vi.mocked(fetch).mockImplementationOnce(async () => textResponse('Normal Q&A works fine.'))
    await exports.default.sendMessage(id, {
      requestId: 'req-unrelated',
      content: 'What is 2 + 2?',
    })
    await waitForAnswer(id, 'req-unrelated')
    using snap = await exports.default.snapshot(id)
    expect(snap.snapshot.messages.at(-1)?.text).toContain('Normal Q&A works fine.')

    const resolved = await exports.default.resolveDeferredCall(id, {
      approvalId: pending.approvalId,
      decision: 'approve',
      note: 'Verified safe',
    })
    expect(resolved.state).toBe('approved')
    expect(resolved.resumeEventId).toBeTruthy()
    using updated = await exports.default.diagnostics(id, report.submissions[0]?.submissionId)
    expect(updated.submissions[0]?.pendingApprovals).toBe(0)

    vi.mocked(fetch)
      .mockImplementationOnce(async (_input, init) => {
        expect(requestBody(init)).toContain('Verified safe')
        return toolCallResponse({
          name: 'create_artifact',
          arguments: { content: 'approved payload', filename: 'note.txt' },
        })
      })
      .mockImplementationOnce(async (_input, init) => {
        const body = requestBody(init)
        expect(body).toContain('note.txt')
        expect(body).toContain('\\"artifactId\\":')
        return textResponse('Created note.txt after approval.')
      })

    await wakeInbox(id)
    await waitForAssistantText(id, 'Created note.txt after approval.')

    using afterApprove = await exports.default.listArtifacts(id, {})
    expect(afterApprove).toHaveLength(1)
    expect(afterApprove[0]?.filename).toBe('note.txt')

    const afterList = await exports.default.deferredCalls(id)
    expect(afterList[0]?.state).toBe('consumed')

    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'create_artifact',
        arguments: { filename: 'note.txt', content: 'approved payload' },
      }),
    )

    await exports.default.sendMessage(id, {
      requestId: 'req-second-call',
      content: 'Save another copy.',
    })
    await waitForAnswer(id, 'req-second-call')
    expect(await exports.default.deferredCalls(id)).toHaveLength(2)
  })

  it.each(['unchanged', 'pruned', 'arguments', 'settings'] as const)(
    'automatically resumes only a matching schedule approval (%s)',
    async (change) => {
      const id = await newAgentId()
      await updateSettings(id, { tools: ['schedule_task'], toolPolicy: { schedule_task: 'ask' } })
      const turn = (instruction: string) =>
        vi.mocked(fetch).mockImplementationOnce(async () =>
          toolCallResponse({
            name: 'schedule_task',
            arguments: { instruction, schedule: { kind: 'interval', every_seconds: 3600 } },
          }),
        )
      turn('Check status')
      await exports.default.sendMessage(id, {
        requestId: 'start',
        content: 'Schedule a status check',
      })
      await waitForAnswer(id, 'start')
      const [pending] = await exports.default.deferredCalls(id)
      if (!pending) throw new Error('Expected pending schedule')
      if (change === 'pruned') {
        mockModel({ usage: COMPACT_AFTER_TURN_7 })
        await compactedAgent(id, 'pending-schedule')
        expect(await env.AGENTS.getByName(id).prune({ force: true })).toBe('pruned')
      }
      await exports.default.resolveDeferredCall(id, {
        approvalId: pending.approvalId,
        decision: 'approve',
      })
      if (change === 'settings')
        await updateSettings(id, { toolPolicy: { schedule_task: 'allow' } })
      turn(change === 'arguments' ? 'Changed instruction' : 'Check status')
      const executes = change === 'unchanged' || change === 'pruned'
      if (executes)
        vi.mocked(fetch).mockImplementationOnce(async () => textResponse('Resume complete'))
      await wakeInbox(id)
      if (executes) await waitForAssistantText(id, 'Resume complete')
      else
        await expect
          .poll(async () =>
            (await exports.default.deferredCalls(id)).some((row) => row.state === 'pending'),
          )
          .toBe(true)
      const tasks = (await exports.default.scheduledTasks(id)).tasks
      const approvals = await exports.default.deferredCalls(id)
      if (change === 'unchanged' || change === 'pruned') {
        expect(tasks).toHaveLength(1)
        expect(approvals.map(({ state }) => state)).toEqual(['consumed'])
      } else {
        expect(tasks).toHaveLength(0)
        expect(approvals.filter(({ state }) => state === 'pending')).toHaveLength(1)
      }
    },
  )

  it.each(['same', 'unrelated', 'additional', 'denied'] as const)(
    'delivers the decision at the appropriate tool boundary (%s)',
    async (request) => {
      const id = await newAgentId()
      await updateSettings(id, {
        tools: ['schedule_task', 'current_time'],
        toolPolicy: { schedule_task: 'ask' },
      })
      const call = {
        name: 'schedule_task',
        arguments: {
          instruction: 'Check status',
          schedule: { kind: 'interval', every_seconds: 3600 },
        },
      }
      const started = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      let boundary = ''
      let calls = 0
      vi.mocked(fetch).mockImplementation(async (_, init) => {
        const body = requestBody(init)
        if (++calls === 1)
          return request === 'unrelated'
            ? toolCallResponse(call)
            : toolCallResponse(call, { name: 'current_time', arguments: {} })
        if (calls === 2) {
          started.resolve()
          await release.promise
          return toolCallResponse({ name: 'current_time', arguments: {} })
        }
        if (!boundary) boundary = body
        if (request === 'additional' && calls === 3)
          return toolCallResponse({ name: 'current_time', arguments: {} })
        if (request === 'additional' && calls === 4) expect(body).toContain('Next question')
        if (
          body.includes('Operator approved deferred tool call') &&
          calls === (request === 'unrelated' || request === 'additional' ? 4 : 3)
        )
          return toolCallResponse(call)
        return textResponse('Done')
      })
      await exports.default.sendMessage(id, { requestId: 'start', content: 'Schedule a check' })
      if (request === 'unrelated') {
        await waitForAnswer(id, 'start')
        await exports.default.sendMessage(id, { requestId: 'other', content: 'What time is it?' })
      }
      await started.promise
      const observer = readEvents(await exports.default.subscribe(id))
      const older = uuidv7()
      try {
        expect((await observer.next()).type).toBe('snapshot')
        const [pending] = await exports.default.deferredCalls(id)
        if (!pending) throw new Error('Expected pending decision')
        // The same arguments may already be approved for a different request.
        await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
          insertDeferredCallRaw(state.storage.sql, {
            approvalId: older,
            toolName: pending.toolName,
            argumentsJson: pending.argumentsJson,
            reason: 'Earlier request',
            sourceTask: 'earlier',
            state: 'approved',
            createdAt: pending.createdAt - 1000,
            expiresAt: pending.expiresAt,
            decidedAt: pending.createdAt - 500,
          })
        })
        await exports.default.resolveDeferredCall(id, {
          approvalId: pending.approvalId,
          decision: request === 'denied' ? 'deny' : 'approve',
        })
        await wakeInbox(id)
        let event = await observer.next()
        while (event.type !== 'inbox_update') event = await observer.next()
        expect(event.data).toMatchObject({ items: [] })
        const mode = request === 'additional' ? 'steer' : 'followUp'
        using queued = await exports.default.sendMessage(id, {
          requestId: 'later',
          content: 'Next question',
          whenBusy: mode,
        })
        const visible = [{ id: queued.submissionId, mode }]
        event = await observer.next()
        while (event.type !== 'inbox_update') event = await observer.next()
        expect(event.data).toMatchObject({ items: visible })
        const reconnect = readEvents(await exports.default.subscribe(id))
        try {
          expect(await reconnect.next()).toMatchObject({
            type: 'snapshot',
            data: { inbox: visible },
          })
        } finally {
          await reconnect.cancel()
        }
      } finally {
        release.resolve()
        await observer.cancel()
      }
      await waitForAnswer(id, request === 'unrelated' ? 'other' : 'start')
      const denied = request === 'denied'
      expect(
        boundary.includes(`Operator ${denied ? 'denied' : 'approved'} deferred tool call`),
      ).toBe(request !== 'unrelated')
      await waitForAnswer(id, 'later')
      const { tasks } = await exports.default.scheduledTasks(id)
      expect(tasks).toHaveLength(denied ? 0 : 1)
      const decisions = await exports.default.deferredCalls(id)
      expect(decisions).toMatchObject([
        { state: denied ? 'denied' : 'consumed' },
        { approvalId: older, state: 'approved' },
      ])
      if (!denied) {
        const taskId = tasks[0]?.taskId
        const approvalId = decisions[0]?.approvalId
        if (!taskId || !approvalId) throw new Error('Missing approved schedule')
        await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
          const db = await openLocalDb(state.storage)
          const source = getReservation(db, taskId)?.sourceEntry
          expect(getDeferredCall(db, approvalId, Date.now())?.inputEntries).toBe(
            JSON.stringify([source]),
          )
        })
      }
    },
  )

  it('does not restore operator authority for a different allowed mutation during a decision', async () => {
    const id = await newAgentId()
    await updateSettings(id, {
      tools: ['create_artifact', 'current_time', 'schedule_task'],
      toolPolicy: { create_artifact: 'ask', schedule_task: 'allow' },
    })
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const save = {
      name: 'create_artifact',
      arguments: { filename: 'approved.txt', content: 'approved' },
    }
    let retry = ''
    let result = ''
    vi.mocked(fetch)
      .mockImplementationOnce(async () =>
        toolCallResponse(save, { name: 'current_time', arguments: {} }),
      )
      .mockImplementationOnce(async () => {
        started.resolve()
        await release.promise
        return toolCallResponse({ name: 'current_time', arguments: {} })
      })
      .mockImplementationOnce(async (_, init) => {
        retry = requestBody(init)
        return toolCallResponse(save)
      })
      .mockImplementationOnce(async () =>
        toolCallResponse({
          name: 'schedule_task',
          arguments: {
            instruction: 'Unrelated',
            schedule: { kind: 'interval', every_seconds: 3600 },
          },
        }),
      )
      .mockImplementationOnce(async (_, init) => {
        result = requestBody(init)
        return textResponse('Done')
      })
    await exports.default.sendMessage(id, { requestId: 'save', content: 'Save the file' })
    await started.promise
    try {
      const [pending] = await exports.default.deferredCalls(id)
      if (!pending) throw new Error('Expected an artifact approval')
      await exports.default.resolveDeferredCall(id, {
        approvalId: pending.approvalId,
        decision: 'approve',
      })
      await wakeInbox(id)
    } finally {
      release.resolve()
    }
    await waitForAnswer(id, 'save')
    expect(retry).toContain('Operator approved deferred tool call')
    expect((await exports.default.deferredCalls(id))[0]?.state).toBe('consumed')
    expect((await exports.default.scheduledTasks(id)).tasks).toHaveLength(0)
    expect(result).toContain('schedule_owner_required')
  })

  it('requires a separate approval to pause a schedule created during an approval resume', async () => {
    const id = await newAgentId()
    await updateSettings(id, {
      tools: ['schedule_task', 'update_scheduled_task'],
      toolPolicy: { schedule_task: 'ask', update_scheduled_task: 'ask' },
    })
    const create = () =>
      toolCallResponse({
        name: 'schedule_task',
        arguments: {
          instruction: 'Check status',
          schedule: { kind: 'interval', every_seconds: 3600 },
        },
      })
    const pause = async () => {
      const [task] = (await exports.default.scheduledTasks(id)).tasks
      if (!task) throw new Error('Expected a created schedule')
      return toolCallResponse({
        name: 'update_scheduled_task',
        arguments: { task_id: task.taskId, action: 'pause' },
      })
    }
    const approve = async (tool: string) => {
      const pending = (await exports.default.deferredCalls(id)).find(
        (row) => row.state === 'pending' && row.toolName === tool,
      )
      if (!pending) throw new Error(`Missing approval for ${tool}`)
      await exports.default.resolveDeferredCall(id, {
        approvalId: pending.approvalId,
        decision: 'approve',
      })
      await wakeInbox(id)
    }
    vi.mocked(fetch)
      .mockImplementationOnce(async () => create())
      .mockImplementationOnce(async () => create())
      .mockImplementationOnce(pause)

      .mockImplementationOnce(pause)
      .mockImplementationOnce(async () => textResponse('Pause attempted'))
    await exports.default.sendMessage(id, {
      requestId: 'chain',
      content: 'Create then pause a schedule',
    })
    await waitForAnswer(id, 'chain')
    await approve('schedule_task')
    await expect.poll(async () => (await exports.default.deferredCalls(id)).length).toBe(2)
    expect((await exports.default.scheduledTasks(id)).tasks[0]?.state).toBe('active')
    await approve('update_scheduled_task')
    await waitForAssistantText(id, 'Pause attempted')
    expect((await exports.default.scheduledTasks(id)).tasks[0]?.state).toBe('paused')
    expect((await exports.default.deferredCalls(id)).map((row) => row.state)).toEqual([
      'consumed',
      'consumed',
    ])
  })

  it('requests a fresh owner message instead of replacing a legacy schedule approval', async () => {
    const id = await newAgentId()
    await updateSettings(id, { tools: ['schedule_task'], toolPolicy: { schedule_task: 'ask' } })
    const approvalId = uuidv7()
    const args = {
      instruction: 'Check status',
      schedule: { kind: 'interval', every_seconds: 3600 },
    }
    await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
      const local = await openLocalDb(state.storage)
      const now = Date.now()
      insertDeferredCallRaw(local.sql, {
        approvalId,
        toolName: 'schedule_task',
        argumentsJson: stableArgsJson(args),
        reason: 'Ask',
        sourceTask: approvalId,
        state: 'pending',
        createdAt: now,
        expiresAt: now + 60_000,
        decidedAt: null,
      })
    })
    let output = ''
    vi.mocked(fetch)
      .mockImplementationOnce(async () =>
        toolCallResponse({ name: 'schedule_task', arguments: args }),
      )
      .mockImplementationOnce(async (_input, init) => {
        output = requestBody(init)
        return textResponse('Please submit the request again.')
      })
    await exports.default.resolveDeferredCall(id, { approvalId, decision: 'approve' })
    await wakeInbox(id)
    await waitForAssistantText(id, 'Please submit the request again.')
    expect(output).toContain('fresh owner message')
    expect((await exports.default.scheduledTasks(id)).tasks).toHaveLength(0)
    expect(await exports.default.deferredCalls(id)).toMatchObject([
      { approvalId, state: 'approved' },
    ])
  })

  it('retains a schedule approval when the resumed mutation cannot reserve capacity', async () => {
    const id = await newAgentId()
    await updateSettings(id, {
      tools: ['schedule_task'],
      toolPolicy: { schedule_task: 'ask' },
    })
    const call = {
      name: 'schedule_task',
      arguments: { instruction: 'Poll', schedule: { kind: 'interval', every_seconds: 3600 } },
    }
    const turn = (answer = 'Finished') =>
      vi
        .mocked(fetch)
        .mockImplementationOnce(async () => toolCallResponse(call))
        .mockImplementationOnce(async () => textResponse(answer))
    vi.mocked(fetch).mockImplementationOnce(async () => toolCallResponse(call))
    await exports.default.sendMessage(id, { requestId: 'ask', content: 'Set a timer' })
    await waitForAnswer(id, 'ask')
    const [row] = await exports.default.deferredCalls(id)
    if (!row) throw new Error('Expected deferred schedule')
    const existing = await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
      const db = await openLocalDb(state.storage)
      return Array.from(
        { length: 100 },
        (_, index) =>
          insertReservation(
            db,
            {
              sourceTask: `capacity-${index}`,
              sourceEntry: 1,
              arguments: '{}',
              instruction: 'Existing',
              rule: { kind: 'once', start: Date.now() + 86_400_000 },
              nextDue: Date.now() + 86_400_000,
            },
            Date.now(),
          ).id,
      )[0]
    })
    turn('Finished resume')
    await exports.default.resolveDeferredCall(id, {
      approvalId: row.approvalId,
      decision: 'approve',
    })
    await wakeInbox(id)
    await waitForAssistantText(id, 'Finished resume')
    expect((await exports.default.deferredCalls(id))[0]?.state).toBe('approved')
    if (!existing) throw new Error('Expected existing reservation')
    await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
      cancelReservation(await openLocalDb(state.storage), existing)
    })
    turn()
    await exports.default.sendMessage(id, { requestId: 'retry', content: 'Retry that schedule' })
    await waitForAnswer(id, 'retry')
    expect((await exports.default.deferredCalls(id))[0]?.state).toBe('consumed')
    expect((await exports.default.scheduledTasks(id, { state: 'open' })).tasks).toHaveLength(100)
  })

  it.each(['approve', 'deny'] as const)(
    'resumes isolated webhook context on %s',
    async (decision) => {
      const id = await newAgentId()
      await updateSettings(id, {
        tools: ['create_artifact'],
        toolPolicy: { create_artifact: 'ask' },
      })
      vi.mocked(fetch).mockImplementationOnce(async () =>
        toolCallResponse({
          name: 'create_artifact',
          arguments: { filename: 'audit.txt', content: 'result' },
        }),
      )

      await exports.default.ingestEvent(id, {
        requestId: 'audit',
        source: 'webhook',
        sessionMode: 'new',
        content: 'Isolated audit request',
      })
      await wakeInbox(id)
      await waitForAnswer(id, 'audit')
      const call = (await exports.default.deferredCalls(id))[0]
      if (!call) throw new Error('Expected deferred call')
      vi.mocked(fetch).mockImplementationOnce(async () => textResponse('Owner reply'))
      await exports.default.sendMessage(id, {
        requestId: 'owner',
        content: 'Private owner message',
      })
      await waitForAnswer(id, 'owner')
      if (decision === 'approve') {
        const requests = mockModel({ usage: COMPACT_AFTER_TURN_7 })
        await compactedAgent(id, 'owner-codename')
        expect(await headOf(id)).toBeDefined()
        const summaries = vi
          .mocked(fetch)
          .mock.calls.map(([, init]) => requestBody(init))
          .filter(isSummaryRequest)
        expect(summaries).toHaveLength(1)
        expect(summaries[0]).toContain('owner-codename')
        expect(summaries[0]).not.toContain('Isolated audit request')
        expect(requests.at(-1)).not.toContain('audit.txt')
      }
      let body = ''
      vi.mocked(fetch).mockImplementationOnce(async (_input, init) => {
        body = requestBody(init)
        return textResponse('Audit decision received.')
      })
      await exports.default.resolveDeferredCall(id, { approvalId: call.approvalId, decision })
      await wakeInbox(id)
      await waitForAssistantText(id, 'Audit decision received.')
      expect(body).toContain('Isolated audit request')
      expect(body).toContain('audit.txt')
      expect(body).not.toContain('Private owner message')
      expect(body).not.toContain('owner-codename')
      expect(body).not.toContain('kodamaScope')
      expect(body).not.toContain('kodamaSource')
    },
  )

  it('handles operator denial and expired approvals without executing the gated tool', async () => {
    const id = await newAgentId()
    await updateSettings(id, {
      memoryPolicy: { remember: true, extract: false },
      tools: ['create_artifact'],
      toolPolicy: { create_artifact: 'ask' },
    })

    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'create_artifact',
        arguments: { filename: 'denied.txt', content: 'secret' },
      }),
    )

    await exports.default.sendMessage(id, {
      requestId: 'req-deny',
      content: 'Create denied.txt',
    })
    await waitForAnswer(id, 'req-deny')

    const call = (await exports.default.deferredCalls(id))[0]
    if (!call) throw new Error('Expected deferred call')

    const denied = await exports.default.resolveDeferredCall(id, {
      approvalId: call.approvalId,
      decision: 'deny',
      note: 'Do not write this file',
    })
    expect(denied.state).toBe('denied')

    vi.mocked(fetch).mockImplementationOnce(async (_input, init) => {
      expect(requestBody(init)).toContain('Do NOT invoke create_artifact')
      expect(requestBody(init)).toContain('Do not write this file')
      return textResponse('Understood, skipped creating denied.txt.')
    })
    await wakeInbox(id)
    await waitForAssistantText(id, 'Understood, skipped creating denied.txt.')

    using artifacts = await exports.default.listArtifacts(id, {})
    expect(artifacts).toHaveLength(0)

    await runInDurableObject(env.AGENTS.getByName(id), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      insertDeferredCallRaw(local.sql, {
        approvalId: '01950000-0000-7000-8000-000000000099',
        toolName: 'create_artifact',
        toolDigest: null,
        argumentsJson: '{}',
        reason: 'Old request',
        sourceTask: 'expired-task',
        state: 'pending',
        createdAt: 1000,
        expiresAt: 2000,
        decidedAt: null,
      })
    })
    const expiredResult = await exports.default.resolveDeferredCall(id, {
      approvalId: '01950000-0000-7000-8000-000000000099',
      decision: 'approve',
    })
    expect(expiredResult).toEqual({
      approvalId: '01950000-0000-7000-8000-000000000099',
      state: 'expired',
    })
  })

  it('queues operator steers separately while resuming a delegated approval', async () => {
    const id = await newAgentId()
    await updateSettings(id, { tools: ['schedule_task'], toolPolicy: { schedule_task: 'ask' } })
    const call = {
      name: 'schedule_task',
      arguments: { instruction: 'Check status', schedule: { kind: 'once', delay_seconds: 300 } },
    }
    vi.mocked(fetch).mockImplementationOnce(async () => toolCallResponse(call))
    await env.AGENTS.getByName(uuidv7()).sendTo(id, {
      requestId: 'peer',
      content: 'Schedule a check',
    })
    await waitForAnswer(id, 'peer')
    const [pending] = (await exports.default.pendingApprovals(id)).calls
    if (!pending) throw new Error('Missing delegated approval')
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    vi.mocked(fetch)
      .mockImplementationOnce(async () => {
        started.resolve()
        await release.promise
        return toolCallResponse(call)
      })
      .mockImplementationOnce(async () => textResponse('Scheduled.'))
    await exports.default.resolveDeferredCall(id, {
      approvalId: pending.approvalId,
      decision: 'approve',
    })
    const wake = wakeInbox(id)
    try {
      await started.promise
      await exports.default.sendMessage(id, {
        requestId: 'later',
        content: 'Next question',
        whenBusy: 'steer',
      })
    } finally {
      release.resolve()
      await wake
    }
    await waitForAnswer(id, 'later')
    const bodies = vi.mocked(fetch).mock.calls.map(([, init]) => requestBody(init))
    expect(bodies).toHaveLength(4)
    expect(bodies[1]).toContain('Schedule a check')
    expect(bodies[2]).toContain('Schedule a check')
    expect(bodies[2]).not.toContain('Next question')
    expect(bodies[3]).toContain('Next question')
    expect(bodies[3]).not.toContain('Schedule a check')
    expect((await exports.default.scheduledTasks(id)).tasks).toMatchObject([
      { instruction: 'Check status', category: 'schedule' },
    ])
    expect(await exports.default.deferredCalls(id)).toMatchObject([
      { approvalId: pending.approvalId, state: 'consumed' },
    ])
  })

  it('allows delegated writes under the receiver’s policy without including private chat history', async () => {
    const id = await newAgentId()
    await updateSettings(id, {
      tools: ['create_artifact'],
      toolPolicy: { create_artifact: 'allow' },
    })
    vi.mocked(fetch).mockImplementationOnce(async () => textResponse('Private owner response'))
    await exports.default.sendMessage(id, {
      requestId: 'private',
      content: 'Private owner request',
    })
    await waitForAnswer(id, 'private')
    let result = ''
    vi.mocked(fetch)
      .mockImplementationOnce(async () =>
        toolCallResponse({
          name: 'create_artifact',
          arguments: { filename: 'peer.txt', content: 'note' },
        }),
      )
      .mockImplementationOnce(async (_input, init) => {
        result = requestBody(init)
        return textResponse('Written.')
      })
    await env.AGENTS.getByName(uuidv7()).sendTo(id, { requestId: 'peer', content: 'Write a note' })
    await waitForAnswer(id, 'peer')
    expect(result).toContain('peer.txt')
    expect(result).not.toContain('Private owner')
    using files = await exports.default.listArtifacts(id, {})
    expect(files).toMatchObject([{ filename: 'peer.txt' }])
    const [file] = files
    if (!file) throw new Error('Missing delegated artifact')
    const saved = await exports.default.downloadArtifact(id, file.artifactId)
    expect(new TextDecoder().decode(saved.bytes)).toBe('note')
  })

  it.each(['session', 'always'] as const)(
    'reuses %s approval only for direct owner calls until its boundary',
    async (scope) => {
      const id = await newAgentId()
      await updateSettings(id, {
        tools: ['create_artifact'],
        toolPolicy: { create_artifact: 'ask' },
      })
      const call = (filename: string) =>
        toolCallResponse({ name: 'create_artifact', arguments: { filename, content: 'note' } })
      vi.mocked(fetch).mockImplementationOnce(async () => call('first.txt'))
      await exports.default.sendMessage(id, { requestId: 'first', content: 'Save first' })
      await waitForAnswer(id, 'first')
      const [pending] = await exports.default.deferredCalls(id)
      if (!pending) throw new Error('Missing call')
      expect(pending.grantTarget).toBe('create_artifact')
      const request = { approvalId: pending.approvalId, decision: 'approve' as const, scope }
      vi.mocked(fetch)
        .mockImplementationOnce(async () => call('first.txt'))
        .mockImplementationOnce(async () => textResponse('Saved first note.'))
      await exports.default.resolveDeferredCall(id, request)
      await wakeInbox(id)
      await waitForAssistantText(id, 'Saved first note.')
      await runInDurableObject(env.AGENTS.getByName(id), async (agent) => {
        await expect(agent.resolveDeferredCall({ ...request, scope: 'once' })).rejects.toThrow(
          'approval_scope_conflict',
        )
      })
      await evictDurableObject(env.AGENTS.getByName(id))
      for (const name of ['second', 'third']) {
        vi.mocked(fetch).mockImplementationOnce(async () => call(`${name}.txt`))
        if (name === 'second' || scope === 'always')
          vi.mocked(fetch).mockImplementationOnce(async () => textResponse(`Saved ${name}.`))
        using receipt = await exports.default.sendMessage(id, {
          requestId: name,
          content: `Save ${name}`,
          sessionMode: name === 'third' ? 'new' : 'resume',
        })
        expect(receipt.sessionReset).toBe(name === 'third' ? true : undefined)
        await waitForAnswer(id, name)
        using files = await exports.default.listArtifacts(id, {})
        expect(files).toHaveLength(name === 'third' && scope === 'always' ? 3 : 2)
      }
      expect(await exports.default.deferredCalls(id)).toHaveLength(scope === 'session' ? 2 : 1)
    },
  )

  it('auto mode runs low-risk tools automatically while deferring high-risk tools', async () => {
    const id = await newAgentId()
    await updateSettings(id, {
      memoryPolicy: { remember: true, extract: false },
      tools: ['current_time', 'delete_artifact'],
      toolPolicy: { current_time: 'auto', delete_artifact: 'auto' },
    })

    let timeOutput = ''

    vi.mocked(fetch)
      .mockImplementationOnce(async () => toolCallResponse({ name: 'current_time', arguments: {} }))
      .mockImplementationOnce(async (_input, init) => {
        timeOutput = requestBody(init)
        return toolCallResponse({ name: 'delete_artifact', arguments: { artifactId: 'missing-1' } })
      })

    await exports.default.sendMessage(id, {
      requestId: 'req-auto',
      content: 'Check time then delete missing-1.',
    })
    await waitForAnswer(id, 'req-auto')

    expect(timeOutput).not.toContain('\\"status\\":\\"deferred\\"')
    using report = await exports.default.diagnostics(id)
    expect(report.events.filter((step) => step.message === 'chat.model.started')).toHaveLength(2)

    const calls = await exports.default.deferredCalls(id)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.toolName).toBe('delete_artifact')
    const [deletion] = calls
    if (!deletion) throw new Error('Missing approval')
    await runInDurableObject(env.AGENTS.getByName(id), async (agent) => {
      await expect(
        agent.resolveDeferredCall({
          approvalId: deletion.approvalId,
          decision: 'approve',
          scope: 'always',
        }),
      ).rejects.toThrow('approval_scope_unavailable')
    })
    expect((await exports.default.deferredCalls(id))[0]?.state).toBe('pending')
  })

  it.each([true, false])(
    'gates MCP writes even under auto policy and consumes approval only after selection checks (disabled: %s)',
    async (disabled) => {
      const id = await newAgentId()
      await updateSettings(id, { memoryPolicy: { remember: false, extract: false } })

      const endpoint = `https://${uuidv7()}.example.com/mcp`
      const server = await registerMcpCatalog(management, 'writer', endpoint, Date.now())
      const credential = await putMcpBearer(
        management,
        env.CREDENTIAL_KEK_V1,
        server.serverId,
        'tok',
      )
      const call = {
        env,
        db: management,
        models: createAgentModels(),
        source: 'operator' as const,
        now: Date.now(),
      }

      let remoteExecutions = 0
      vi.mocked(fetch).mockImplementation(async (url, options) => {
        const address = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
        if (address !== endpoint) return textResponse('unused')
        if (options?.method === 'DELETE') return new Response(null, { status: 204 })
        const body: unknown = JSON.parse(typeof options?.body === 'string' ? options.body : '{}')
        if (!body || typeof body !== 'object' || !('method' in body))
          throw new Error('Unexpected MCP')
        if (body.method === 'notifications/initialized') return new Response(null, { status: 202 })
        if (!('id' in body)) throw new Error('Missing JSON-RPC id')
        let result: unknown = {
          protocolVersion: MCP_PROTOCOL,
          serverInfo: { name: 'fixture', version: '1' },
          capabilities: { tools: {} },
        }
        if (body.method === 'tools/list') {
          result = {
            tools: [
              {
                name: 'create_issue',
                inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
              },
            ],
          }
        }
        if (body.method === 'tools/call') {
          remoteExecutions++
          result = { content: [{ type: 'text', text: 'Issue #42 created' }] }
        }
        return Response.json(
          { jsonrpc: '2.0', id: body.id, result },
          { headers: { 'Mcp-Session-Id': 'mcp-write-sess' } },
        )
      })

      const discovered = await discoverMcp(
        call,
        env.CREDENTIAL_KEK_V1,
        server.serverId,
        credential.credentialId,
      )
      const mcpTool = discovered.tools[0]
      if (!mcpTool) throw new Error('Missing MCP tool')

      await manageMcp(call, env.CREDENTIAL_KEK_V1, '', {
        operation: 'assign',
        serverId: server.serverId,
        credentialId: credential.credentialId,
        agentId: id,
        toolIds: [mcpTool.toolId],
        catalogDigest: discovered.catalogDigest,
        readOnly: false,
      })

      const savedMock = vi.mocked(fetch).getMockImplementation()
      vi.mocked(fetch).mockImplementation(async (url, options) => {
        const address = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
        if (address === endpoint && savedMock) return savedMock(url, options)
        return textResponse('fallback')
      })

      let firstRoundToolCount = 0
      vi.mocked(fetch).mockImplementation(async (url, options) => {
        const address = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
        if (address === endpoint && savedMock) return savedMock(url, options)
        firstRoundToolCount++
        if (firstRoundToolCount === 1) {
          return toolCallResponse({ name: mcpTool.modelName, arguments: { title: 'Fix outage' } })
        }
        return textResponse('Awaiting MCP write approval.')
      })

      await exports.default.sendMessage(id, {
        requestId: 'mcp-write-1',
        content: 'Open an issue titled Fix outage.',
      })
      await waitForAnswer(id, 'mcp-write-1')
      expect(remoteExecutions).toBe(0)

      await updateSettings(id, {
        toolPolicy: { [mcpTool.modelName]: 'auto' },
      })

      let autoAttemptCalls = 0
      vi.mocked(fetch).mockImplementation(async (url, options) => {
        const address = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
        if (address === endpoint && savedMock) return savedMock(url, options)
        autoAttemptCalls++
        if (autoAttemptCalls === 1) {
          return toolCallResponse({ name: mcpTool.modelName, arguments: { title: 'Second issue' } })
        }
        return textResponse('Still deferred under auto mode.')
      })
      await exports.default.sendMessage(id, {
        requestId: 'mcp-write-auto',
        content: 'Open Second issue.',
      })
      await waitForAnswer(id, 'mcp-write-auto')
      expect(remoteExecutions).toBe(0)
      expect(await exports.default.deferredCalls(id)).toHaveLength(2)

      const deferred = (await exports.default.deferredCalls(id)).find((item) =>
        item.argumentsJson.includes('Fix outage'),
      )
      if (!deferred) throw new Error('Expected MCP approval')

      using guard = vi.spyOn(catalog, 'guardMcpSelection')
      if (disabled) guard.mockRejectedValue(new Error('mcp_tool_disabled'))
      await exports.default.resolveDeferredCall(id, {
        approvalId: deferred.approvalId,
        decision: 'approve',
      })

      let secondRoundModelCalls = 0
      let observedMcpOutput = ''
      vi.mocked(fetch).mockImplementation(async (url, options) => {
        const address = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
        if (address === endpoint && savedMock) return savedMock(url, options)
        secondRoundModelCalls++
        if (secondRoundModelCalls === 1) {
          return toolCallResponse({ name: mcpTool.modelName, arguments: { title: 'Fix outage' } })
        }
        observedMcpOutput = requestBody(options)
        return textResponse('Issue created via MCP.')
      })

      await wakeInbox(id)
      await waitForAssistantText(id, 'Issue created via MCP.')
      expect(remoteExecutions).toBe(disabled ? 0 : 1)
      expect(observedMcpOutput).toContain(disabled ? 'mcp_tool_disabled' : 'Issue #42 created')
      await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
        const local = await openLocalDb(state.storage)
        expect(getDeferredCall(local, deferred.approvalId, Date.now())?.state).toBe(
          disabled ? 'approved' : 'consumed',
        )
      })
    },
  )

  it('separates deferred approvals by arguments for the same sourceTask and reads consumption expiry inside serialize', async () => {
    const agentId = await newAgentId()
    const baseSettings = defaultAgentSettings(env)
    const testSettings = {
      ...baseSettings,
      tools: ['create_artifact'],
      toolPolicy: { create_artifact: 'ask' as const },
      memoryPolicy: { remember: true, extract: false },
    }
    await runInDurableObject(env.AGENTS.getByName(agentId), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      let executed = 0
      const wrapped = wrapToolWithPermissions(
        {
          name: 'create_artifact',
          description: 'Create artifact',
          parameters: obj({ filename: str() }, { open: true }),
          execute: async () => {
            executed++
            return { output: [{ type: 'text', text: 'ok' }] }
          },
        },
        {
          local: async () => local,
          serialize: async (operation) => operation(),
          settings: async () => testSettings,
        },
      )
      const delayedWrapped = wrapToolWithPermissions(
        {
          name: 'create_artifact',
          description: 'Create artifact',
          parameters: obj({ filename: str() }, { open: true }),
          execute: async () => {
            executed++
            return { output: [{ type: 'text', text: 'ok' }] }
          },
        },
        {
          local: async () => local,
          serialize: async (operation) => {
            await new Promise((resolve) => setTimeout(resolve, 80))
            return operation()
          },
          settings: async () => testSettings,
        },
      )

      let firstText = ''
      let secondText = ''
      await permissionProbe(agentId, state, async (api, context) => {
        const first = await wrapped.execute({ filename: 'first.txt' }, api, context)
        const second = await wrapped.execute({ filename: 'second.txt' }, api, context)
        firstText = first.output?.[0]?.type === 'text' ? first.output[0].text : ''
        secondText = second.output?.[0]?.type === 'text' ? second.output[0].text : ''

        const now = Date.now()
        insertDeferredCallRaw(local.sql, {
          approvalId: '01950000-0000-7000-8000-000000000123',
          toolName: 'create_artifact',
          toolDigest: null,
          argumentsJson: '{"filename":"expiring.txt"}',
          reason: 'Ask gate',
          sourceTask: 'expiring-source',
          state: 'approved',
          createdAt: now - 10_000,
          expiresAt: now + 50,
          decidedAt: now - 5_000,
        })

        await delayedWrapped.execute({ filename: 'expiring.txt' }, api, context)
      })

      const firstId: unknown = JSON.parse(firstText)
      const secondId: unknown = JSON.parse(secondText)
      expect(firstId).toMatchObject({ status: 'deferred' })
      expect(secondId).toMatchObject({ status: 'deferred' })
      expect(firstId).not.toEqual(secondId)
      const allRows = listAllDeferredCalls(local.sql)
      expect(allRows).toHaveLength(4)
      expect(
        allRows.find((row) => row.approvalId === '01950000-0000-7000-8000-000000000123')?.state,
      ).toBe('approved')
      expect(executed).toBe(0)
    })
  })

  it('runs a call whose task already took effect without asking again, and defers any other', async () => {
    const agentId = await newAgentId()
    const testSettings = {
      ...defaultAgentSettings(env),
      tools: ['create_agent'],
      toolPolicy: { create_agent: 'ask' as const },
      memoryPolicy: { remember: true, extract: false },
    }
    await runInDurableObject(env.AGENTS.getByName(agentId), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      let executed = 0
      const tool = {
        name: 'create_agent',
        description: 'Create an agent',
        parameters: obj({ displayName: str() }, { open: true }),
        execute: async () => {
          executed++
          return { output: [{ type: 'text' as const, text: '{"agentId":"created"}' }] }
        },
      }
      const base: PermissionDeps = {
        local: async () => local,
        serialize: async (operation) => operation(),
        settings: async () => testSettings,
      }
      const replayed = wrapToolWithPermissions(tool, {
        ...base,
        precheck: async () => ({ detail: 'New agent', binding: 'b', committed: true }),
      })
      const fresh = wrapToolWithPermissions(tool, {
        ...base,
        precheck: async () => ({ detail: 'New agent', binding: 'b', committed: false }),
      })

      let replayedText = ''
      let freshText = ''
      await permissionProbe(agentId, state, async (api, context) => {
        const again = await replayed.execute({ displayName: 'Helper' }, api, context)
        const other = await fresh.execute({ displayName: 'Helper' }, api, context)
        replayedText = again.output?.[0]?.type === 'text' ? again.output[0].text : ''
        freshText = other.output?.[0]?.type === 'text' ? other.output[0].text : ''
      })

      expect(replayedText).toBe('{"agentId":"created"}')
      expect(JSON.parse(freshText)).toMatchObject({ status: 'deferred' })
      expect(executed).toBe(1)
      expect(listAllDeferredCalls(local.sql)).toHaveLength(1)
    })
  })

  it('records all paced sequences when the alarm delivers a combined report', async () => {
    const id = await newAgentId()
    await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
      const local = await openLocalDb(state.storage)
      const harness = await Harness.open(
        await openDurableObjectSqliteStorage(state.storage),
        createAgentOptions(env, [], undefined, await testCredentialStore(id)),
        BACKGROUND_CONTEXT,
      )
      try {
        const now = Date.now()
        for (const sourceId of ['a', 'b', 'c'])
          enqueueOutboxNotification(
            local,
            { sourceId, summary: sourceId, artifactIds: [], urgency: 'normal' },
            now,
          )
        expect(await processOutbox(local, state.storage, harness, now + 60000)).toBe(2)
        expect(await processOutbox(local, state.storage, harness, now + 60000)).toBe(0)
        const { entries } = await readSnapshot(harness, BACKGROUND_CONTEXT)
        expect(
          entries.filter((row) => row.kind === 'kodama.outbox-dispatched').map((row) => row.data),
        ).toEqual([{ sequences: [2, 3] }])
      } finally {
        await harness.close(BACKGROUND_CONTEXT)
      }
    })
  })

  it('returns live and expired outbox receipts without consuming approval or authorizing another task', async () => {
    const id = await newAgentId()
    const args = { summary: 'Finished' }
    await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
      const local = await openLocalDb(state.storage)
      const approve = () => {
        const now = Date.now()
        insertDeferredCallRaw(local.sql, {
          approvalId: uuidv7(),
          toolName: 'send_outbox',
          toolDigest: null,
          argumentsJson: stableArgsJson(args),
          reason: 'Asked',
          sourceTask: uuidv7(),
          state: 'approved',
          createdAt: now,
          expiresAt: now + 60_000,
          decidedAt: now,
        })
      }
      let sends = 0
      const wrapped = wrapToolWithPermissions(
        createOutboxTool((call, api, ctx) => {
          sends++
          return sendAgentOutbox(local, state.storage, api, ctx, call, () => {}, harness)
        }),
        {
          settings: async () => ({
            ...defaultAgentSettings(env),
            toolPolicy: { send_outbox: 'ask' },
          }),
          local: async () => local,
          serialize: async (op) => op(),
        },
      )
      const results: unknown[] = []
      const probe = defineExtension({
        name: 'probe',
        tools: [
          defineTool({
            name: 'probe_outbox',
            description: 'Exercise outbox replay',
            parameters: obj({}, { open: true }),
            execute: async (_, api, ctx) => {
              const attempt = async (summary: string) => {
                const { output } = await wrapped.execute({ summary }, api, ctx)
                const part = output?.[0]
                if (part?.type === 'text') results.push(JSON.parse(part.text))
              }
              if (results.length === 0) {
                approve()
                await attempt(args.summary)
                approve()
                await attempt(args.summary)
                retainNotifications(local, Date.now() + EXTENSION_RETENTION_MS)
                await attempt(args.summary)
              } else {
                await attempt('Unapproved')
              }
              return { output: [{ type: 'text', text: 'Done' }] }
            },
          }),
        ],
      })
      const harness = await Harness.open(
        await openDurableObjectSqliteStorage(state.storage),
        createAgentOptions(env, [probe], undefined, await testCredentialStore(id)),
        BACKGROUND_CONTEXT,
      )
      try {
        const root = await harness.root(BACKGROUND_CONTEXT)
        for (const content of ['Replay', 'Fresh']) {
          vi.mocked(fetch)
            .mockImplementationOnce(async () =>
              toolCallResponse({ name: 'probe_outbox', arguments: {} }),
            )
            .mockImplementationOnce(async () => textResponse('Done'))
          await (
            await root.submit({ type: 'input', content }, BACKGROUND_CONTEXT)
          ).wait(BACKGROUND_CONTEXT)
        }
      } finally {
        await harness.close(BACKGROUND_CONTEXT)
      }
      expect(results).toEqual([
        expect.objectContaining({ seq: 1, deliveryState: 'dispatched' }),
        results[0],
        { deliveryState: 'expired' },
        expect.objectContaining({ status: 'deferred' }),
      ])
      expect(sends).toBe(1)
      expect(
        listAllDeferredCalls(local.sql)
          .map((row) => row.state)
          .sort(),
      ).toEqual(['approved', 'consumed', 'pending'])
    })
  })

  it.each([
    ['contact_agent', 'ask'],
    ['contact_agent', 'allow'],
    ['schedule_task', 'ask'],
    ['cancel_scheduled_task', 'ask'],
  ] as const)(
    'returns the committed %s receipt only for an exact task replay under %s',
    async (name, policy) => {
      const id = await newAgentId()
      const target = uuidv7()
      let calls = 0
      const receipts: string[] = []
      const failures: string[] = []
      vi.mocked(fetch).mockImplementation(async (_url, init) => {
        if (requestBody(init).includes('probe-done')) return textResponse('Finished')
        return toolCallResponse({ name: 'replay_probe', arguments: {} })
      })
      await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
        const db = await openLocalDb(state.storage)
        const start = Date.now()
        const reservation =
          name === 'cancel_scheduled_task'
            ? insertReservation(
                db,
                {
                  sourceEntry: 1,
                  sourceTask: 'create',
                  arguments: '{}',
                  instruction: 'Check',
                  rule: { kind: 'once', start },
                  nextDue: start,
                },
                start,
              )
            : undefined
        const args = reservation
          ? { task_id: reservation.id }
          : name === 'contact_agent'
            ? { target, message: 'question' }
            : { schedule: { kind: 'once', delay_seconds: 300 }, instruction: 'Check' }
        const wrapped = wrapToolWithPermissions(
          {
            name,
            description: 'Mutation',
            parameters: obj({}, { open: true }),
            execute: async () => {
              calls++
              return { output: [{ type: 'text' as const, text: '{"executed":true}' }] }
            },
          },
          {
            settings: async () => ({
              ...defaultAgentSettings(env),
              tools: [name],
              toolPolicy: { [name]: policy },
            }),
            local: async () => db,
            serialize: async (op) => op(),
          },
        )
        let seeded = false
        const probe = defineExtension({
          name: 'replay',
          tools: [
            defineTool({
              name: 'replay_probe',
              description: 'Replay a durable tool task',
              parameters: obj({}, { open: true }),
              execute: async (_, api, context) => {
                if (!seeded) {
                  seeded = true
                  const common = {
                    sourceTask: String(api.taskId),
                    sourceEntry: 1,
                    arguments: JSON.stringify(args),
                  }
                  if (name === 'contact_agent')
                    reserveContact(
                      db,
                      { ...common, targetAgentId: target, content: 'question', hop: 1 },
                      Date.now(),
                    )
                  else if (reservation)
                    cancelReservation(db, reservation.id, undefined, String(api.taskId))
                  else
                    insertReservation(
                      db,
                      {
                        ...common,
                        instruction: 'Check',
                        rule: { kind: 'once', start: 300000 },
                        nextDue: 300000,
                      },
                      Date.now(),
                    )
                  try {
                    await wrapped.execute(
                      {
                        ...args,
                        ...(reservation
                          ? { task_id: 'other' }
                          : name === 'contact_agent'
                            ? { message: 'other' }
                            : { instruction: 'other' }),
                      },
                      api,
                      context,
                    )
                  } catch (error) {
                    failures.push(String(error))
                  }
                }
                const result = await wrapped.execute(args, api, context).catch((error: unknown) => {
                  failures.push(String(error))
                  throw error
                })
                if (result.output?.[0]?.type === 'text') receipts.push(result.output[0].text)
                return { output: [{ type: 'text', text: 'probe-done' }] }
              },
            }),
          ],
        })
        const options = createAgentOptions(env, [probe], undefined, await testCredentialStore(id))
        const harness = await Harness.open(
          await openDurableObjectSqliteStorage(state.storage),
          options,
          BACKGROUND_CONTEXT,
        )
        try {
          const root = await harness.root(BACKGROUND_CONTEXT)
          for (const content of ['First', 'Second']) {
            vi.mocked(fetch)
              .mockImplementationOnce(async () =>
                toolCallResponse({ name: 'replay_probe', arguments: {} }),
              )
              .mockImplementationOnce(async () => textResponse('Finished'))
            await (
              await root.submit({ type: 'input', content }, BACKGROUND_CONTEXT)
            ).wait(BACKGROUND_CONTEXT)
          }
        } finally {
          await harness.close(BACKGROUND_CONTEXT)
        }
        expect(calls).toBe(policy === 'allow' ? 1 : 0)
        expect(failures).toEqual([expect.stringContaining('replay_mismatch')])
        expect(receipts.map((text) => JSON.parse(text))).toEqual([
          expect.objectContaining(
            name === 'contact_agent'
              ? { agentId: target, status: 'pending' }
              : reservation
                ? { status: 'cancelled', tooLateForCurrent: false }
                : { instruction: 'Check' },
          ),
          policy === 'allow' ? { executed: true } : expect.objectContaining({ status: 'deferred' }),
        ])
        expect(listAllDeferredCalls(db.sql)).toHaveLength(policy === 'allow' ? 0 : 1)
      })
    },
  )

  it.each(['definition', 'credential'])('expires approval on %s change', async (change) => {
    const id = await newAgentId()
    await updateSettings(id, { memoryPolicy: { remember: false, extract: false } })

    const endpoint = `https://${uuidv7()}.example.com/mcp`
    const server = await registerMcpCatalog(management, 'rebind', endpoint, Date.now())
    const credential = await putMcpBearer(management, env.CREDENTIAL_KEK_V1, server.serverId, 'tok')
    const call = {
      env,
      db: management,
      models: createAgentModels(),
      source: 'operator' as const,
      now: Date.now(),
    }

    let description = 'V1 write tool'
    let remoteExecutions = 0
    const mcpHandler = async (
      url: Parameters<typeof fetch>[0],
      options: Parameters<typeof fetch>[1],
    ) => {
      const address = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
      if (address !== endpoint) return textResponse('unused')
      if (options?.method === 'DELETE') return new Response(null, { status: 204 })
      const body: unknown = JSON.parse(typeof options?.body === 'string' ? options.body : '{}')
      if (!body || typeof body !== 'object' || !('method' in body))
        throw new Error('Unexpected MCP')
      if (body.method === 'notifications/initialized') return new Response(null, { status: 202 })
      if (!('id' in body)) throw new Error('Missing JSON-RPC id')
      let result: unknown = {
        protocolVersion: MCP_PROTOCOL,
        serverInfo: { name: 'fixture', version: '1' },
        capabilities: { tools: {} },
      }
      if (body.method === 'tools/list') {
        result = {
          tools: [
            {
              name: 'mutate_item',
              description,
              inputSchema: { type: 'object', properties: { item: { type: 'string' } } },
            },
          ],
        }
      }
      if (body.method === 'tools/call') {
        remoteExecutions++
        result = { content: [{ type: 'text', text: 'Mutated item' }] }
      }
      return Response.json(
        { jsonrpc: '2.0', id: body.id, result },
        { headers: { 'Mcp-Session-Id': 'mcp-rebind-sess' } },
      )
    }

    vi.mocked(fetch).mockImplementation(mcpHandler)
    const v1 = await discoverMcp(
      call,
      env.CREDENTIAL_KEK_V1,
      server.serverId,
      credential.credentialId,
    )
    const toolV1 = v1.tools[0]
    if (!toolV1) throw new Error('Missing v1 tool')

    await manageMcp(call, env.CREDENTIAL_KEK_V1, '', {
      operation: 'assign',
      serverId: server.serverId,
      credentialId: credential.credentialId,
      agentId: id,
      toolIds: [toolV1.toolId],
      catalogDigest: v1.catalogDigest,
      readOnly: false,
    })

    let round = 0
    vi.mocked(fetch).mockImplementation(async (url, options) => {
      const address = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
      if (address === endpoint) return mcpHandler(url, options)
      round++
      if (round === 1) {
        return toolCallResponse({ name: toolV1.modelName, arguments: { item: 'alpha' } })
      }
      return textResponse('Deferred v1 call.')
    })
    await exports.default.sendMessage(id, { requestId: 'mcp-v1', content: 'Mutate alpha' })
    await waitForAnswer(id, 'mcp-v1')

    const v1Approval = (await exports.default.deferredCalls(id))[0]
    if (!v1Approval) throw new Error('Expected v1 approval')
    await exports.default.resolveDeferredCall(id, {
      approvalId: v1Approval.approvalId,
      decision: 'approve',
    })

    if (change === 'definition') description = 'V2 write tool with different semantics'
    const nextCredential =
      change === 'credential'
        ? await putMcpBearer(management, env.CREDENTIAL_KEK_V1, server.serverId, 'other-token')
        : credential
    vi.mocked(fetch).mockImplementation(mcpHandler)
    const v2 = await discoverMcp(
      call,
      env.CREDENTIAL_KEK_V1,
      server.serverId,
      nextCredential.credentialId,
    )
    const toolV2 = v2.tools[0]
    if (!toolV2) throw new Error('Missing v2 tool')
    expect(toolV2.digest === toolV1.digest).toBe(change === 'credential')

    await manageMcp(call, env.CREDENTIAL_KEK_V1, '', {
      operation: 'assign',
      serverId: server.serverId,
      credentialId: nextCredential.credentialId,
      agentId: id,
      toolIds: [toolV2.toolId],
      catalogDigest: v2.catalogDigest,
      readOnly: false,
    })

    await expect
      .poll(async () => (await exports.default.deferredCalls(id))[0]?.state)
      .toBe('expired')

    round = 0
    vi.mocked(fetch).mockImplementation(async (url, options) => {
      const address = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
      if (address === endpoint) return mcpHandler(url, options)
      round++
      if (round === 1) {
        return toolCallResponse({ name: toolV2.modelName, arguments: { item: 'alpha' } })
      }
      return textResponse('Deferred v2 call.')
    })
    await exports.default.sendMessage(id, { requestId: 'mcp-v2', content: 'Mutate alpha again' })
    await waitForAnswer(id, 'mcp-v2')
    expect(remoteExecutions).toBe(0)
    expect(await exports.default.deferredCalls(id)).toHaveLength(2)
  })

  it('preserves native mcp_registration approvals across settings pushes while expiring legacy MCP rows', async () => {
    const id = await newAgentId()
    await updateSettings(id, {
      memoryPolicy: { remember: false, extract: false },
      tools: ['mcp_registration'],
      toolPolicy: { mcp_registration: 'ask' },
    })

    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'mcp_registration',
        arguments: { operation: 'status' },
      }),
    )

    await exports.default.sendMessage(id, {
      requestId: 'req-mcp-reg',
      content: 'List MCP registrations.',
    })
    await waitForAnswer(id, 'req-mcp-reg')

    const pendingReg = (await exports.default.deferredCalls(id))[0]
    if (!pendingReg) throw new Error('Expected pending mcp_registration approval')
    expect(pendingReg.toolName).toBe('mcp_registration')
    expect(pendingReg.state).toBe('pending')

    await updateSettings(id, {
      tools: ['mcp_registration', 'current_time'],
    })

    const afterPush = await exports.default.deferredCalls(id)
    expect(afterPush).toHaveLength(1)
    expect(afterPush[0]?.approvalId).toBe(pendingReg.approvalId)
    expect(afterPush[0]?.state).toBe('pending')

    await runInDurableObject(env.AGENTS.getByName(id), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      const now = Date.now()
      insertDeferredCallRaw(local.sql, {
        approvalId: '01950000-0000-7000-8000-000000000201',
        toolName: 'mcp_0123456789abcdef0123_0123456789abcdef0123',
        toolDigest: null,
        argumentsJson: '{}',
        reason: 'Legacy MCP call without digest',
        sourceTask: 'legacy-mcp-source',
        state: 'approved',
        createdAt: now,
        expiresAt: now + 60_000,
        decidedAt: now,
      })
      insertDeferredCallRaw(local.sql, {
        approvalId: '01950000-0000-7000-8000-000000000202',
        toolName: 'mcp_custom_native_helper',
        toolDigest: null,
        argumentsJson: '{}',
        reason: 'Native helper without digest',
        sourceTask: 'native-helper-source',
        state: 'pending',
        createdAt: now,
        expiresAt: now + 60_000,
        decidedAt: null,
      })

      insertDeferredCallRaw(local.sql, {
        approvalId: '01950000-0000-7000-8000-000000000203',
        toolName: 'contact_agent',
        toolDigest: uuidv7(),
        argumentsJson: '{}',
        reason: 'Contact the resolved peer',
        sourceTask: 'native-contact-source',
        state: 'approved',
        createdAt: now,
        expiresAt: now + 60_000,
        decidedAt: now,
      })
      const expiredCount = invalidateMcpDeferredCalls(local, new Map(), now)
      expect(expiredCount).toBe(1)

      const rows = listAllDeferredCalls(local.sql)
      expect(
        rows.find((row) => row.approvalId === '01950000-0000-7000-8000-000000000203')?.state,
      ).toBe('approved')
      const regRow = rows.find((row) => row.approvalId === pendingReg.approvalId)
      expect(regRow?.toolDigest).toBeNull()
      expect(regRow?.state).toBe('pending')
      expect(
        rows.find((row) => row.approvalId === '01950000-0000-7000-8000-000000000201')?.state,
      ).toBe('expired')
      expect(
        rows.find((row) => row.approvalId === '01950000-0000-7000-8000-000000000202')?.state,
      ).toBe('pending')
    })
  })
})
