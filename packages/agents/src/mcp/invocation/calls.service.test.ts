import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { ROOT_CONVERSATION_ID, type EntryId, type EntryRecord } from '@earendil-works/pi-durable'
import { expect, it } from 'vite-plus/test'
import { openLocalDb } from '../../agent/local-db/local.ts'
import { newAgentId } from '../../testing/management.ts'
import { findLatestMcpCallRunId, listAllMcpCalls } from './calls.repository.ts'
import {
  beginMcpCall,
  finishMcpCall,
  interruptMcpCalls,
  mcpRecoveryEpoch,
  pruneMcpCalls,
} from './calls.service.ts'

function isEntryId(value: number): value is EntryId {
  return Number.isSafeInteger(value) && value >= 0
}

function operatorEntry(id: number): EntryRecord {
  if (!isEntryId(id)) throw new Error('Invalid operator entry ID')
  return {
    id,
    conversationId: ROOT_CONVERSATION_ID,
    kind: 'kodama.operator-message',
    model: [{ role: 'user', content: 'Create a branch.', timestamp: 1 }],
  }
}

it('finds the later inserted run for two calls to the same tool in one millisecond', async () => {
  const stub = env.AGENTS.getByName(await newAgentId())
  await runInDurableObject(stub, async (_, { storage }) => {
    const local = await openLocalDb(storage)
    beginMcpCall(local, '999', 'operator:1', 'write', 42)
    beginMcpCall(local, '998', 'operator:2', 'write', 42)
    expect(findLatestMcpCallRunId(local, 'write')).toBe('operator:2')
  })
})

it('only resets a mixed peer and operator retry fence for the exact approved call', async () => {
  const stub = env.AGENTS.getByName(await newAgentId())
  await runInDurableObject(stub, async (_, { storage }) => {
    const local = await openLocalDb(storage)
    beginMcpCall(local, '999', 'operator:1', 'write')
    finishMcpCall(local, '999', 'mcp_outcome_unknown')
    const peer = { ...operatorEntry(2), kind: 'kodama.agent-message', data: { scheduledHop: null } }
    const inputs = [peer, operatorEntry(3)]
    for (const readOnly of [true, false]) {
      expect(mcpRecoveryEpoch(local, inputs, 'write', { readOnly })).toBe('operator:1')
    }
    const scheduled = { ...peer, data: { scheduledHop: 0 } }
    for (const [index, original] of [inputs, [scheduled], [operatorEntry(1)], [peer]].entries()) {
      const approvalId = `decision-${index}`
      const approved = mcpRecoveryEpoch(local, original, 'write', { readOnly: false, approvalId })
      expect(approved).toBe(`approval:${approvalId}:${original.at(-1)?.id}`)
      expect(() => beginMcpCall(local, String(1000 + index), approved, 'write')).not.toThrow()
    }
  })
})

it('uses the operator entry ID without parsing legacy handoff rewrite metadata', async () => {
  const stub = env.AGENTS.getByName(await newAgentId())
  await runInDurableObject(stub, async (_, { storage }) => {
    const local = await openLocalDb(storage)
    const operator = { ...operatorEntry(7), data: { handoffRewrite: { legacy: true } } }
    expect(mcpRecoveryEpoch(local, [operator], 'write', { readOnly: false })).toBe('operator:7')
  })
})

it('retains an unacknowledged response fence across eviction and receipt retention', async () => {
  const stub = env.AGENTS.getByName(await newAgentId())
  await runInDurableObject(stub, async (_, state) => {
    const local = await openLocalDb(state.storage)
    beginMcpCall(local, '999', 'operator:1', 'read', 1)
    finishMcpCall(local, '999', undefined, 2)
    pruneMcpCalls(local, 'operator:1')
    expect(listAllMcpCalls(local)[0]?.state).toBe('succeeded')
  })
  await evictDurableObject(stub)
  await runInDurableObject(stub, async (_, state) => {
    const local = await openLocalDb(state.storage)
    interruptMcpCalls(local)
    expect(listAllMcpCalls(local)[0]?.state).toBe('outcome_unknown')
    expect(() => beginMcpCall(local, '1000', 'operator:1', 'read')).toThrow(
      'mcp_retry_requires_new_operator_input',
    )
    expect(() => beginMcpCall(local, '1001', 'operator:2', 'read')).not.toThrow()
  })
})
