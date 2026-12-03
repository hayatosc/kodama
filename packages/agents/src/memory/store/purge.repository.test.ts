/** The memory purge removes ledger rows with the records they name, batch by batch. @module */
import { describe, expect, it } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import { context, db, write } from '../../testing/memory.ts'
import { listMemoryLedgerOrphanRecords } from '../../testing/test-db.repository.ts'
import { agentScope } from './db.ts'
import { purgeAgentMemoryBatch } from './purge.repository.ts'
import { applyOperation } from './records.service.ts'

describe('purgeAgentMemoryBatch', () => {
  it('leaves no ledger row behind a record it deletes in a small batch', async () => {
    const agentId = uuidv7()
    const scope = agentScope(agentId)
    const first = await write({
      scope,
      kind: 'fact',
      content: 'uses npm',
      sourceAgentId: agentId,
      sourceEntries: { from: 1, to: 1 },
    })
    await write({ scope, kind: 'fact', content: 'uses vite', sourceAgentId: agentId })
    // A conflict logs a second ledger row for the first record, after the second record's row.
    const late = await applyOperation(db, context(), {
      type: 'supersede',
      oldId: first,
      oldRevision: 2,
      record: {
        scope,
        kind: 'fact',
        content: 'uses pnpm',
        sourceAgentId: agentId,
        origin: 'remember',
        sourceEntries: { from: 2, to: 2 },
        observedAt: Date.now(),
      },
    })
    expect(late.status).toBe('conflict')
    while ((await purgeAgentMemoryBatch(db, agentId, 1)) > 0)
      expect(await listMemoryLedgerOrphanRecords(db)).toEqual([])
  })
})
