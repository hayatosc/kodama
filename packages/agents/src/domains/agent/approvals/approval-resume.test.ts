import { ROOT_CONVERSATION_ID, type EntryId, type EntryRecord } from '@earendil-works/pi-durable'
import { expect, it } from 'vite-plus/test'
import { BACKGROUND_CONTEXT, withCancel } from '@earendil-works/chord/context'
import { withHarness } from '../../../testing/harness.ts'
import { approvalNotice, mutationInputs, steeredApprovals } from './approval-resume.ts'

function isEntryId(value: number): value is EntryId {
  return Number.isSafeInteger(value) && value >= 0
}

function event(source: string): EntryRecord {
  const id = 7
  if (!isEntryId(id)) throw new Error('Invalid test entry ID')
  return {
    id,
    conversationId: ROOT_CONVERSATION_ID,
    kind: 'kodama.event-message',
    data: { source, approvalId: 'decision' },
  }
}

it('accepts an approval ID only from a single approval event', () => {
  const approval = event('approval')
  expect(approvalNotice([approval])).toEqual({ approvalId: 'decision', entryId: approval.id })
  expect(approvalNotice([event('webhook')])).toBeUndefined()
  expect(approvalNotice([approval, event('webhook')])).toBeUndefined()
})

it('restores only the matched invocation, keeping later operator inputs and rejecting mixed authority', async () => {
  function operator(id: number): EntryRecord {
    if (!isEntryId(id)) throw new Error('Invalid operator entry ID')
    return {
      id,
      conversationId: ROOT_CONVERSATION_ID,
      kind: 'kodama.operator-message',
      model: [{ role: 'user', content: 'Request', timestamp: 1 }],
    }
  }
  const owner = operator(2)
  const next = operator(8)
  const decision = {
    ...event('approval'),
    data: { source: 'approval', approvalId: 'decision', ownerEntryId: owner.id },
  }
  const entries = [owner, decision, next]
  const resume = { entryId: decision.id, inputEntries: JSON.stringify([owner.id, next.id]) }
  await withHarness({}, async (harness) => {
    expect(await mutationInputs(harness, BACKGROUND_CONTEXT, entries)).toEqual(entries)
    expect(steeredApprovals(entries)?.inputs).toEqual([owner, next])
    expect(await mutationInputs(harness, BACKGROUND_CONTEXT, entries, resume)).toEqual([owner])
    for (const mixed of [
      [owner, decision, { ...next, kind: 'kodama.agent-message' }],
      [owner, event('approval'), next],
      [next, decision, owner],
    ]) {
      expect(steeredApprovals(mixed)).toEqual({ inputs: mixed, notices: [] })
      await expect(mutationInputs(harness, BACKGROUND_CONTEXT, mixed, resume)).rejects.toThrow(
        'approval_execution_changed',
      )
    }
    await expect(
      mutationInputs(harness, BACKGROUND_CONTEXT, [owner, decision], resume),
    ).rejects.toThrow('approval_execution_changed')
  })
})

it('rejects an archive record with a different ID even if it claims owner authority', async () => {
  await withHarness({}, async (harness) => {
    const approval = event('approval')
    await expect(
      mutationInputs(harness, BACKGROUND_CONTEXT, [approval], {
        entryId: approval.id,
        inputEntries: '[42]',
        archivedEntry: async () => ({ ...approval, kind: 'kodama.operator-message' }),
      }),
    ).rejects.toThrow('Execution input entry is unavailable')
  })
})

it('rejects a cancelled resume while the archive lookup is still pending', async () => {
  await withHarness({}, async (harness) => {
    const approval = event('approval')
    const { context, cancel } = withCancel(BACKGROUND_CONTEXT)
    const started = Promise.withResolvers<void>()
    const archive = Promise.withResolvers<EntryRecord | undefined>()
    const inputs = mutationInputs(harness, context, [approval], {
      entryId: approval.id,
      inputEntries: '[42]',
      archivedEntry: () => {
        started.resolve()
        return archive.promise
      },
    })
    await started.promise
    const reason = new Error('Resume cancelled')
    cancel(reason)
    await expect(inputs).rejects.toBe(reason)
    archive.resolve(undefined)
  })
})

it('reports malformed stored input IDs as unavailable provenance', async () => {
  await withHarness({}, async (harness) => {
    const approval = event('approval')
    await expect(
      mutationInputs(harness, BACKGROUND_CONTEXT, [approval], {
        entryId: approval.id,
        inputEntries: '[1,',
      }),
    ).rejects.toThrow('approval_inputs_unavailable')
  })
})
