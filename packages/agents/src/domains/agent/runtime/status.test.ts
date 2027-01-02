import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeAll, expect, it, vi } from 'vite-plus/test'
import { uuidv7 } from '../../../shared/uuid.ts'
import { newAgentId, seedOnce, updateSettings } from '../../../testing/management.ts'
import { mockModel, say } from '../../../testing/conversation.ts'
import { toolCallResponse, type ToolCall } from '../../../testing/model.ts'
import { insertDeferredCallRaw } from '../../../testing/test-db.ts'
import { openLocalDb } from '../../object-storage/db.ts'

beforeAll(seedOnce)
afterEach(() => vi.restoreAllMocks())

async function inspect(id: string, calls: ToolCall[]) {
  const bodies = mockModel({
    usage: () => 5,
    answer: (_, n) => {
      const call = calls[n]
      return call && toolCallResponse(call)
    },
  })
  await say(id, 'inspect', 'Inspect runtime')
  using report = await exports.default.diagnostics(id)
  expect(report.events.filter((e) => e.message === 'chat.tool').map((e) => e.tool)).toEqual(
    calls.map((call) => call.name),
  )
  return bodies.findLast((body) => body.includes('"model"')) ?? ''
}

it('reports the actual build and recent usage, excluding disabled tools and private settings', async () => {
  const id = await newAgentId()
  await updateSettings(id, {
    tools: ['current_time', 'web_fetch'],
    toolPolicy: { web_fetch: 'deny' },
  })
  const body = await inspect(id, [
    { name: 'runtime_info', arguments: {} },
    { name: 'get_usage', arguments: {} },
  ])
  expect(body).toContain('piDurable')
  expect(body).toContain('keylessConcurrency')
  expect(body).toContain('modelCalls')
  expect(body).toContain('inputTokens')
  expect(body).not.toContain('credentialId')
  const enabled = body.split('enabledTools').at(-1)?.split(']')[0]
  expect(enabled).toContain('current_time')
  expect(enabled).not.toContain('web_fetch')
})

it('lists pending calls and decisions without arguments, notes or another agent’s approvals', async () => {
  const id = await newAgentId()
  const pending = uuidv7()
  const denied = uuidv7()
  await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
    const db = await openLocalDb(state.storage)
    for (const approvalId of [pending, denied])
      insertDeferredCallRaw(db.sql, {
        approvalId,
        toolName: 'create_artifact',
        argumentsJson: '{"content":"hidden text"}',
        reason: 'private reason',
        sourceTask: approvalId,
        state: approvalId === pending ? 'pending' : 'denied',
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      })
  })
  const status = { name: 'approval_status', arguments: { approvalId: denied } }
  const body = await inspect(id, [{ name: 'list_approvals', arguments: {} }, status])
  expect(body).toContain(pending)
  expect(body).toContain('denied')
  expect(body).not.toMatch(/hidden text|private reason/)
  const other = await inspect(await newAgentId(), [status])
  expect(other).toContain('not_found')
})
