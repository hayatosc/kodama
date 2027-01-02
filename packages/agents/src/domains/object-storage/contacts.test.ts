import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vite-plus/test'
import { MAX_CONTACT_RESULT_BYTES } from '../../protocol/contact.ts'
import { EXTENSION_RETENTION_MS } from '../../protocol/maintenance.ts'
import { uuidv7 } from '../../shared/uuid.ts'
import {
  deleteAllNotifications,
  insertDeferredCallRaw,
  listAllNotifications,
  updateContactRequestFailed,
} from '../../testing/test-db.ts'
import { boundedContactResult } from '../agent/contact/contact.ts'
import { openLocalDb } from './db.ts'
import { consumeApprovedCall, getDeferredCall } from './approvals.ts'
import {
  acceptContact,
  acknowledgeReceipt,
  actionableContacts,
  contactReceipt,
  contactReplay,
  contactRequest,
  contactView,
  deferContact,
  finishContactAcknowledgement,
  listContacts,
  nextContactWake,
  pendingContacts,
  reserveContact,
  reserveReceipt,
  retainContacts,
  retryContact,
  settleContact,
  updateReceipt,
} from './contacts.ts'

const input = () => ({
  sourceTask: uuidv7(),
  sourceEntry: 1,
  arguments: '{"message":"question"}',
  targetAgentId: uuidv7(),
  content: 'question',
  hop: 1,
})
const answer = () => boundedContactResult('succeeded', 'A retained answer')

describe('sender contact store', () => {
  it('preserves scheduled hops and their absence on lookup and replay', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_, state) => {
      const db = await openLocalDb(state.storage)
      for (const scheduledHop of [0, 5, undefined]) {
        const value = { ...input(), ...(scheduledHop !== undefined && { scheduledHop }) }
        const row = reserveContact(db, value, Date.now())
        for (const stored of [
          row,
          contactRequest(db, row.id),
          contactReplay(db, value.sourceTask, value.arguments),
        ]) {
          expect(stored).toMatchObject(value)
          if (scheduledHop === undefined) expect(stored).not.toHaveProperty('scheduledHop')
        }
      }
    })
  })

  it('finds the earliest retry or expiry in a single query, including at the retention boundary', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_, state) => {
      const db = await openLocalDb(state.storage)
      const now = Date.now()
      expect(nextContactWake(db)).toBeUndefined()
      const receipt = reserveReceipt(db, uuidv7(), 'incoming', now)
      updateReceipt(db, receipt, 10, answer(), now)
      acknowledgeReceipt(db, receipt, now + 20)
      const sent = reserveContact(db, input(), now)
      settleContact(db, sent.id, answer(), now + 10)
      using exec = vi.spyOn(db.sql, 'exec')
      expect(nextContactWake(db)).toBe(now + 10)
      expect(exec).toHaveBeenCalledOnce()
      finishContactAcknowledgement(db, sent.id)
      const expiry = now + 10 + EXTENSION_RETENTION_MS
      retainContacts(db, expiry - 1)
      expect(nextContactWake(db)).toBe(expiry)
      retainContacts(db, expiry)
      expect(nextContactWake(db)).toBe(expiry + 10)
      retainContacts(db, expiry + 10)
      expect(nextContactWake(db)).toBeUndefined()
    })
  })

  it('reads only the due batch and keeps contact payloads out of alarm and attention rows', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_, state) => {
      const db = await openLocalDb(state.storage)
      const now = Date.now()
      for (let i = 0; i < 12; i++) {
        const row = reserveContact(db, input(), now)
        settleContact(
          db,
          row.id,
          boundedContactResult('succeeded', 'reply'.repeat(10_000)),
          now + i,
        )
      }
      const pending = reserveContact(db, input(), now + 20)
      const due = actionableContacts(db, now + 12, 10)
      expect(due).toHaveLength(10)
      expect(due.map((item) => item.retryAt)).toEqual(Array.from({ length: 10 }, (_, i) => now + i))
      expect(actionableContacts(db, now + 1, 10)).toHaveLength(2)
      expect(JSON.stringify(due)).not.toMatch(/question|reply/u)
      expect(pendingContacts(db)).toEqual([
        { id: pending.id, state: 'dispatching', createdAt: now + 20 },
      ])
    })
  })

  it('keeps stable replay identity, refuses changed arguments and never confuses admission with completion', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_, state) => {
      const db = await openLocalDb(state.storage)
      const value = input()
      const first = reserveContact(db, value, 1000)
      expect(contactReplay(db, value.sourceTask, value.arguments)?.id).toBe(first.id)
      expect(() => contactReplay(db, value.sourceTask, '{}')).toThrow('contact_replay_mismatch')
      acceptContact(db, first.id, 42, 2000)
      expect(contactView(contactRequest(db, first.id) ?? first, true, 2000)).toMatchObject({
        contactId: first.id,
        status: 'pending',
        submissionId: 42,
      })
      expect(listAllNotifications(db.sql)).toEqual([])
      expect(listContacts(db).contacts).toHaveLength(1)
    })
  })

  it('lists the same statuses as individual contacts without sending their replies or arguments', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
      const db = await openLocalDb(state.storage)
      const now = Date.now()
      for (const outcome of ['succeeded', 'failed', 'cancelled', 'unanswered'] as const) {
        const row = reserveContact(db, input(), now)
        settleContact(db, row.id, boundedContactResult(outcome, 'reply'.repeat(10_000)), now, false)
      }
      const { contacts } = listContacts(db)
      expect(contacts).toHaveLength(4)
      for (const summary of contacts) {
        const row = contactRequest(db, summary.contactId)
        if (!row) throw new Error('Missing contact')
        expect(summary).toEqual(contactView(row, false))
      }
      expect(JSON.stringify(contacts)).not.toMatch(/question|reply/u)
    })
  })

  it('defers pending delivery and unacknowledged results without shortening backoff or resurrecting an ack', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_, state) => {
      const db = await openLocalDb(state.storage)
      const row = reserveContact(db, input(), 1000)
      deferContact(db, row.id, 2000)
      expect(contactRequest(db, row.id)?.retryAt).toBe(62_000)
      retryContact(db, row.id, 3000)
      retryContact(db, row.id, 4000)
      deferContact(db, row.id, 5000)
      expect(contactRequest(db, row.id)?.retryAt).toBe(124_000)
      settleContact(db, row.id, answer(), 6000)
      deferContact(db, row.id, 7000)
      expect(contactRequest(db, row.id)?.retryAt).toBe(67_000)
      finishContactAcknowledgement(db, row.id)
      deferContact(db, row.id, 8000)
      retryContact(db, row.id, 9000)
      expect(contactRequest(db, row.id)?.retryAt).toBe(0)
    })
  })

  it('atomically records only the first terminal result and notification, even after notification deletion', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_, state) => {
      const db = await openLocalDb(state.storage)
      const first = reserveContact(db, input(), 1000)
      expect(() => settleContact(db, first.id, answer(), -1)).toThrow(
        'Invalid notification timestamp',
      )
      expect(contactRequest(db, first.id)?.settledAt).toBeNull()
      expect(listAllNotifications(db.sql)).toEqual([])
      settleContact(db, first.id, answer(), 2000)
      settleContact(db, first.id, boundedContactResult('failed', 'Later failure'), 3000)
      expect(contactRequest(db, first.id)?.result).toEqual(answer())
      expect(listAllNotifications(db.sql)).toMatchObject([
        { source: 'contact', sourceId: first.id, outcome: 'succeeded', createdAt: 2000 },
      ])
      deleteAllNotifications(db.sql)
      settleContact(db, first.id, answer(), 4000)
      expect(listAllNotifications(db.sql)).toEqual([])
      expect(
        contactReplay(await openLocalDb(state.storage), first.sourceTask, first.arguments)?.id,
      ).toBe(first.id)
    })
  })

  it('does not expire pending or unacknowledged work, but makes retained result expiry explicit', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_, state) => {
      const db = await openLocalDb(state.storage)
      const pending = reserveContact(db, input(), 1000)
      const terminal = reserveContact(db, input(), 1000)
      settleContact(db, terminal.id, answer(), 2000)
      const expiredAt = 2000 + EXTENSION_RETENTION_MS
      retainContacts(db, expiredAt)
      expect(contactRequest(db, terminal.id)?.result).toEqual(answer())
      const unacknowledged = contactRequest(db, terminal.id) ?? terminal
      expect(contactView(unacknowledged, true, expiredAt - 1)).toMatchObject({
        status: 'answered',
        expired: false,
      })
      expect(contactView(unacknowledged, true, expiredAt)).toMatchObject({
        status: 'expired',
        expired: true,
      })
      expect(contactView(unacknowledged, true, expiredAt)).not.toHaveProperty('result')
      expect(contactRequest(db, pending.id)?.settledAt).toBeNull()
      finishContactAcknowledgement(db, terminal.id)
      retainContacts(db, expiredAt)
      const retained = contactRequest(db, terminal.id)
      if (!retained) throw new Error('Missing tombstone')
      expect(retained.result).toBeNull()
      expect(contactView(retained, true, expiredAt)).toMatchObject({
        status: 'expired',
        expired: true,
      })
      settleContact(db, terminal.id, answer(), expiredAt + 1)
      expect(contactRequest(db, terminal.id)?.result).toBeNull()
      expect(listAllNotifications(db.sql)).toHaveLength(1)
      retryContact(db, pending.id, expiredAt)
      expect(contactRequest(db, pending.id)?.retryAt).toBe(expiredAt + 60_000)
    })
  })

  it('bounds pending outbox work and paginates without exposing request content', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_, state) => {
      const db = await openLocalDb(state.storage)
      for (let index = 0; index < 100; index++) reserveContact(db, input(), 1000)
      const value = input()
      const approvalId = uuidv7()
      insertDeferredCallRaw(db.sql, {
        approvalId,
        toolName: 'contact_agent',
        toolDigest: value.targetAgentId,
        argumentsJson: value.arguments,
        reason: 'Ask',
        sourceTask: 'request',
        state: 'approved',
        createdAt: 1,
        decidedAt: 2,
        expiresAt: 10_000,
      })
      const consume = () => {
        if (!consumeApprovedCall(db, 'contact_agent', value.arguments, 1000, value.targetAgentId))
          throw new Error('approval_unavailable')
      }
      expect(() => reserveContact(db, value, 1000, consume)).toThrow('contact_quota')
      expect(getDeferredCall(db, approvalId, 1000)?.state).toBe('approved')
      const first = listContacts(db)
      const second = listContacts(db, first.nextCursor)
      expect(first.contacts).toHaveLength(50)
      expect(second.contacts).toHaveLength(50)
      expect(second.nextCursor).toBeUndefined()
      expect(JSON.stringify(first)).not.toContain('question')
      const id = first.contacts[0]?.contactId
      if (!id) throw new Error('Missing contact')
      updateContactRequestFailed(db.sql, { id, settledAt: 1 })
      expect(() =>
        reserveContact(db, value, 1000, () => {
          consume()
          throw new Error('interrupt_mutation')
        }),
      ).toThrow('interrupt_mutation')
      expect(getDeferredCall(db, approvalId, 1000)?.state).toBe('approved')
      expect(contactReplay(db, value.sourceTask, value.arguments)).toBeUndefined()
      expect(reserveContact(db, value, 1000, consume).state).toBe('dispatching')
      expect(getDeferredCall(db, approvalId, 1000)?.state).toBe('consumed')
    })
  })
})

describe('receiver receipts and answer bounds', () => {
  it('keeps the pruning fence and unacknowledged answer across reopening and applies acknowledgement once', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_, state) => {
      const db = await openLocalDb(state.storage)
      const sender = uuidv7()
      const receipt = reserveReceipt(db, sender, 'stable-request', 1000)
      expect(receipt.submissionId).toBe(0)
      expect(reserveReceipt(db, sender, 'stable-request', 2000)).toEqual(receipt)
      updateReceipt(db, receipt, 42, answer(), 3000)
      updateReceipt(db, receipt, 43, boundedContactResult('failed', 'wrong'), 4000)
      retainContacts(db, 10 * EXTENSION_RETENTION_MS)
      const reopened = await openLocalDb(state.storage)
      expect(contactReceipt(reopened, sender, 'stable-request')).toMatchObject({
        submissionId: 42,
        result: answer(),
        expiresAt: null,
      })
      acknowledgeReceipt(reopened, receipt, 5000)
      acknowledgeReceipt(reopened, receipt, 6000)
      expect(contactReceipt(reopened, sender, 'stable-request')?.expiresAt).toBe(
        5000 + EXTENSION_RETENTION_MS,
      )
      retainContacts(reopened, 5000 + EXTENSION_RETENTION_MS)
      expect(contactReceipt(reopened, sender, 'stable-request')).toMatchObject({
        result: null,
        settledAt: 3000,
      })
      expect(reserveReceipt(reopened, sender, 'stable-request', 7000).settledAt).toBe(3000)
    })
  })

  it('caps UTF-8 text without splitting a code point and reports truncation explicitly', () => {
    expect(boundedContactResult('succeeded', 'a'.repeat(MAX_CONTACT_RESULT_BYTES)).truncated).toBe(
      false,
    )
    const result = boundedContactResult('succeeded', '語'.repeat(MAX_CONTACT_RESULT_BYTES))
    expect(result).toMatchObject({ outcome: 'succeeded', truncated: true })
    expect(new TextEncoder().encode(result.text).byteLength).toBe(65535)
    expect(result.text).not.toContain('\uFFFD')
    expect(result.text).toBe('語'.repeat(21845))
  })
})
