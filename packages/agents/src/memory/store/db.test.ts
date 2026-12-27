import { uuidv7 } from '../../lib/uuid.ts'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vite-plus/test'
import { runBatch } from '../../lib/reylo.ts'
import { listMemoryOpsByIds } from '../../testing/test-db.repository.ts'
import { isScope, memoryDb, readableScopes, workspaceScope } from './db.ts'
import { insertOp } from './statements.repository.ts'
import { findMemoryRecordById } from './records.repository.ts'

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

it('rolls back every statement of a D1 batch when one statement fails', async () => {
  const db = memoryDb(env.MEMORY_DB)
  const [a, b] = [uuidv7(), uuidv7()]
  const op = (opId: string) =>
    insertOp(db, { opId, jobId: 'batch', runId: 'batch', actor: 'test', now: 0 }, 'test', {
      status: 'declined',
    })

  await expect(runBatch(db, [op(a), op(b), op(a)])).rejects.toThrow()

  const stored = await listMemoryOpsByIds(db, { opIdsJson: JSON.stringify([a, b]) })
  expect(stored).toEqual([])
})

it('applies every memory table and column declared in the SQL migrations', async () => {
  const db = memoryDb(env.MEMORY_DB)
  const { results: tables } = await db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations' ORDER BY name",
    )
    .all<{ name: string }>()
  const expectedTables = Object.keys(env.TEST_MIGRATED_COLUMNS).sort(byCodeUnit)
  expect(tables.map((row) => row.name).sort(byCodeUnit)).toEqual(expectedTables)

  for (const [table, columns] of Object.entries(env.TEST_MIGRATED_COLUMNS)) {
    const escapedTable = table.replaceAll('"', '""')
    const columnList = columns.map((col) => `"${col.replaceAll('"', '""')}"`).join(', ')
    await expect(
      db.prepare(`SELECT ${columnList} FROM "${escapedTable}" LIMIT 1`).all(),
    ).resolves.toBeDefined()
  }
})

it('adds the current workspace scope only when a room context is supplied', () => {
  expect(isScope('workspace:room-1')).toBe(true)
  expect(workspaceScope('room-1')).toBe('workspace:room-1')
  expect(readableScopes('agent-1', ['team'], 'room-1')).toEqual([
    'agent:agent-1',
    'shared:team',
    'workspace:room-1',
  ])
  expect(readableScopes('agent-1', ['team'])).toEqual(['agent:agent-1', 'shared:team'])
})

it('defaults legacy records to agent source and keeps checkpoint sources separate', async () => {
  const db = memoryDb(env.MEMORY_DB)
  const id = uuidv7()
  const sourceId = uuidv7()
  await db
    .prepare(
      `INSERT INTO memory_records (
        id, scope, kind, content, search_version, origin, source_agent_id,
        run_id, importance, required, observed_at, created_at, updated_at
      ) VALUES (?, ?, 'fact', 'Legacy fact', 1, 'remember', ?, 'legacy', 0.5, 0, 1, 1, 1)`,
    )
    .bind(id, `agent:${sourceId}`, sourceId)
    .run()
  expect(await findMemoryRecordById(db, id)).toMatchObject({
    sourceKind: 'agent',
    sourceAgentId: sourceId,
    sourceMeta: null,
  })
  await db
    .prepare(
      `INSERT INTO extraction_checkpoints (agent_id, last_entry_id, revision, updated_at)
       VALUES (?, 3, 0, 1)`,
    )
    .bind(sourceId)
    .run()
  await db
    .prepare(
      `INSERT INTO workspace_extraction_checkpoints (workspace_id, last_entry_id, revision, updated_at)
       VALUES (?, 9, 0, 1)`,
    )
    .bind(sourceId)
    .run()
  const agentRow = await db
    .prepare(
      `SELECT agent_id AS agentId, last_entry_id AS lastEntryId
       FROM extraction_checkpoints WHERE agent_id = ?`,
    )
    .bind(sourceId)
    .first<{ agentId: string; lastEntryId: number }>()
  expect(agentRow).toEqual({ agentId: sourceId, lastEntryId: 3 })
  const workspaceRow = await db
    .prepare(
      `SELECT workspace_id AS workspaceId, last_entry_id AS lastEntryId
       FROM workspace_extraction_checkpoints WHERE workspace_id = ?`,
    )
    .bind(sourceId)
    .first<{ workspaceId: string; lastEntryId: number }>()
  expect(workspaceRow).toEqual({ workspaceId: sourceId, lastEntryId: 9 })
})
