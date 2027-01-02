import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { withHarness } from '../../../testing/harness.ts'
import { openLocalDb } from '../../object-storage/db.ts'
import {
  acceptContact,
  actionableContacts,
  contactRequest,
  reserveContact,
  settleContact,
} from '../../object-storage/contacts.ts'
import { attentionOf, snapshotOf } from './views.ts'

afterEach(() => vi.restoreAllMocks())

it('reads snapshots and attention without scanning the task graph or following commits', async () => {
  await withHarness({}, async (harness, state) => {
    const db = await openLocalDb(state.storage)
    const inspect = vi.spyOn(harness, 'inspect')
    const follow = vi.spyOn(harness, 'followCommits')
    expect(await snapshotOf(harness)).toEqual({ messages: [], busy: false })
    expect(await attentionOf(harness, db)).toEqual([])
    expect(inspect).not.toHaveBeenCalled()
    expect(follow).not.toHaveBeenCalled()
  })
})

it('reports an actual model retry wait and exposes only the existing cancel action', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(
    async () =>
      new Response(
        JSON.stringify({ error: { message: 'Rate limited', type: 'rate_limit_error' } }),
        { status: 429, headers: { 'Content-Type': 'application/json' } },
      ),
  )
  await withHarness(
    { retry: { enabled: true, maxRetries: 10, baseDelayMs: 30_000, maxAgentDelayMs: 30_000 } },
    async (harness, state) => {
      const db = await openLocalDb(state.storage)
      const root = await harness.root(BACKGROUND_CONTEXT)
      await root.submit(
        { type: 'input', requestId: 'retry-attention', content: 'Hello' },
        BACKGROUND_CONTEXT,
      )
      await expect
        .poll(
          async () =>
            (await attentionOf(harness, db)).find((item) => item.source === 'execution')?.reason,
        )
        .toBe('model_retry_wait')
      const item = (await attentionOf(harness, db)).find((entry) => entry.source === 'execution')
      expect(item?.actions).toEqual(['cancel'])
      expect(item).not.toHaveProperty('nextRetryAt')
      await root.abort(BACKGROUND_CONTEXT)
      expect(
        (await attentionOf(harness, db)).filter((entry) => entry.source === 'execution'),
      ).toEqual([])
    },
  )
})

it('reports pending contacts behind 100 terminal acknowledgement retries without changing peer state', async () => {
  await withHarness({}, async (harness, state) => {
    const db = await openLocalDb(state.storage)
    const input = {
      sourceEntry: 1,
      arguments: '{}',
      targetAgentId: 'peer',
      content: 'Hello',
      hop: 1,
    }
    for (let index = 0; index < 100; index++) {
      const terminal = reserveContact(db, { ...input, sourceTask: `terminal-${index}` }, 100)
      settleContact(
        db,
        terminal.id,
        { outcome: 'succeeded', text: 'Done', truncated: false, artifactIds: [] },
        200,
      )
    }
    const pending = reserveContact(db, { ...input, sourceTask: 'pending' }, 300)
    const retries = actionableContacts(db, 300, 100)
    expect(retries).toHaveLength(100)
    expect(retries.every((row) => row.state === 'settled' && row.retryAt === 200)).toBe(true)
    expect(await attentionOf(harness, db)).toEqual([
      {
        source: 'contact',
        id: pending.id,
        reason: 'contact_delivery_wait',
        lastProgressAt: 300,
        actions: [],
      },
    ])
    expect(contactRequest(db, pending.id)).toEqual(pending)

    acceptContact(db, pending.id, 1, 400)
    const submitted = contactRequest(db, pending.id)
    expect(await attentionOf(harness, db)).toEqual([
      {
        source: 'contact',
        id: pending.id,
        reason: 'contact_result_wait',
        lastProgressAt: 300,
        actions: [],
      },
    ])
    expect(contactRequest(db, pending.id)).toEqual(submitted)
    expect(actionableContacts(db, 300, 100)).toEqual(retries)
  })
})

it('reports dispatch and result waits without changing peer state', async () => {
  await withHarness({}, async (harness, state) => {
    const db = await openLocalDb(state.storage)
    const pending = reserveContact(
      db,
      {
        sourceTask: 'attention-task',
        sourceEntry: 1,
        arguments: '{}',
        targetAgentId: 'peer',
        content: 'Hello',
        hop: 1,
      },
      100,
    )
    expect(await attentionOf(harness, db)).toContainEqual({
      source: 'contact',
      id: pending.id,
      reason: 'contact_delivery_wait',
      lastProgressAt: 100,
      actions: [],
    })
    acceptContact(db, pending.id, 1, 200)
    expect(await attentionOf(harness, db)).toContainEqual({
      source: 'contact',
      id: pending.id,
      reason: 'contact_result_wait',
      lastProgressAt: 100,
      actions: [],
    })
  })
})

it('reports pending deferred tool approvals and omits expired or decided rows', async () => {
  const { createDeferredCall, decideDeferredCall } =
    await import('../../object-storage/approvals.ts')
  await withHarness({}, async (harness, state) => {
    const db = await openLocalDb(state.storage)
    const now = Date.now()
    const pending = createDeferredCall(
      db,
      {
        toolName: 'create_artifact',
        argumentsJson: '{"name":"report.txt"}',
        reason: 'Tool create_artifact requires operator approval before execution',
        sourceTask: 'task-pending',
      },
      now,
    )
    const decided = createDeferredCall(
      db,
      {
        toolName: 'delete_artifact',
        argumentsJson: '{"id":"art-1"}',
        reason: 'High risk',
        sourceTask: 'task-decided',
      },
      now,
    )
    decideDeferredCall(db, decided.approvalId, 'deny', 'Not needed', now)
    createDeferredCall(
      db,
      {
        toolName: 'execute_code',
        argumentsJson: '{"code":"1+1"}',
        reason: 'Expired request',
        sourceTask: 'task-expired',
      },
      now - 48 * 60 * 60 * 1000,
    )
    expect(await attentionOf(harness, db)).toEqual([
      {
        source: 'approval',
        id: pending.approvalId,
        reason: pending.reason,
        lastProgressAt: now,
        actions: ['approve', 'deny'],
        toolName: 'create_artifact',
      },
    ])
  })
})
