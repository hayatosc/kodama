import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import { LOCAL_MIGRATIONS_TABLE, localMigrations, openLocalDb } from './local.ts'

import {
  claimOutboxReceipt,
  insertNotificationRow,
  retainNotifications,
} from './notifications.repository.ts'
import {
  acceptContact,
  contactRequest,
  reserveContact,
  settleContact,
} from './contacts.repository.ts'
import { claimRememberTurn } from './memory.repository.ts'
import { getReservation, insertReservation } from './scheduled-tasks.repository.ts'

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

describe('local Durable Object SQLite migrations', () => {
  it('restricts pending legacy contacts without restricting new delegations', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_, state) => {
      const db = await openLocalDb(state.storage)
      const reserve = () =>
        reserveContact(
          db,
          {
            sourceTask: uuidv7(),
            sourceEntry: 1,
            arguments: '{}',
            targetAgentId: uuidv7(),
            content: 'Ask',
            hop: 1,
          },
          Date.now(),
        )
      const dispatching = reserve()
      const submitted = reserve()
      acceptContact(db, submitted.id, 1, Date.now())
      const settled = reserve()
      settleContact(
        db,
        settled.id,
        { outcome: 'succeeded', text: 'Done', truncated: false, artifactIds: [] },
        Date.now(),
      )
      db.sql.exec('ALTER TABLE kodama_contact_requests DROP COLUMN scheduled_hop')
      db.sql.exec(
        `DELETE FROM "${LOCAL_MIGRATIONS_TABLE}" WHERE name = ?`,
        '0026_contact_scheduled_hop.sql',
      )
      await openLocalDb(state.storage)
      expect(contactRequest(db, dispatching.id)?.scheduledHop).toBe(5)
      expect(contactRequest(db, submitted.id)).toMatchObject({
        state: 'submitted',
        scheduledHop: 5,
      })
      expect(contactRequest(db, settled.id)).not.toHaveProperty('scheduledHop')
      expect(reserve()).not.toHaveProperty('scheduledHop')
    })
  })

  it('promotes existing recurring follow-ups without changing one-time follow-ups', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_, state) => {
      const local = await openLocalDb(state.storage)
      const start = Date.now()
      const common = {
        sourceEntry: 1,
        arguments: '{}',
        instruction: 'Check',
        category: 'followup',
        followupHop: 2,
        nextDue: start,
      } as const
      const once = insertReservation(
        local,
        { ...common, sourceTask: 'once', rule: { kind: 'once', start } },
        start,
      )
      const recurring = insertReservation(
        local,
        { ...common, sourceTask: 'recurring', rule: { kind: 'interval', every: 60_000, start } },
        start,
      )
      local.sql.exec(
        `DELETE FROM "${LOCAL_MIGRATIONS_TABLE}" WHERE name = ?`,
        '0001_promote_recurring_followups.sql',
      )
      await openLocalDb(state.storage)
      expect(getReservation(local, recurring.id)).toMatchObject({
        category: 'schedule',
        followupHop: 2,
        nextDue: start,
        state: 'active',
      })
      expect(getReservation(local, once.id)).toEqual(once)
    })
  })

  it('backfills receipts for pre-migration outbox items before their payload expires', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_, state) => {
      const db = await openLocalDb(state.storage)
      db.sql.exec('DROP TABLE kodama_outbox_receipts')
      db.sql.exec(
        `DELETE FROM "${LOCAL_MIGRATIONS_TABLE}" WHERE name = ?`,
        '0002_outbox_receipts.sql',
      )
      const row = insertNotificationRow(
        db,
        {
          source: 'outbox',
          sourceId: 'pre-upgrade',
          outcome: 'succeeded',
          summary: 'Legacy alert',
          artifactIds: [],
        },
        1000,
      )
      if (!row) throw new Error('Missing notification')
      await openLocalDb(state.storage)
      retainNotifications(db, row.expiresAt)
      expect(claimOutboxReceipt(db, row.sourceId)).toBe(false)
    })
  })

  it('preserves pre-migration quota and rolls back a slot if its claim cannot commit', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_, state) => {
      const local = await openLocalDb(state.storage)
      local.sql.exec('DROP TABLE kodama_remember_claims')
      local.sql.exec(
        `DELETE FROM "${LOCAL_MIGRATIONS_TABLE}" WHERE name = ?`,
        '0003_remember_claims.sql',
      )
      local.sql.exec('INSERT INTO kodama_remember_turns (entry_id, count) VALUES (1, 2)')
      await openLocalDb(state.storage)
      local.sql.exec(`CREATE TRIGGER fail_claim BEFORE INSERT ON kodama_remember_claims
        BEGIN SELECT RAISE(ABORT, 'claim write interrupted'); END`)
      expect(() => claimRememberTurn(local, 'third', 1, 3)).toThrow('claim write interrupted')
      local.sql.exec('DROP TRIGGER fail_claim')
      expect(claimRememberTurn(local, 'third', 1, 3)).toBe(1)
      expect(claimRememberTurn(local, 'third', 2, 3)).toBe(1)
      expect(claimRememberTurn(local, 'fourth', 1, 3)).toBeUndefined()
    })
  })

  it('applies localMigrations idempotently and exposes every migrated table and column', async () => {
    const result = await runInDurableObject(
      env.AGENTS.getByName(uuidv7()),
      async (_instance, state) => {
        await openLocalDb(state.storage)
        await openLocalDb(state.storage)

        const applied = state.storage.sql
          .exec<{ name: string }>(`SELECT name FROM "${LOCAL_MIGRATIONS_TABLE}" ORDER BY name`)
          .toArray()
          .map((row) => row.name)

        const tableRows = state.storage.sql
          .exec<{ name: string }>(
            `SELECT name FROM sqlite_schema
             WHERE type = 'table'
               AND (name LIKE 'kodama_%' OR name LIKE 'workspace_%')
             ORDER BY name`,
          )
          .toArray()

        const actualColumns: Record<string, string[]> = {}
        for (const row of tableRows) {
          const escaped = row.name.replaceAll('"', '""')
          const pragma = state.storage.sql
            .exec<{ name: string }>(`PRAGMA table_info("${escaped}")`)
            .toArray()
          actualColumns[row.name] = pragma.map((col) => col.name).sort(byCodeUnit)
          const selectCols = pragma.map((col) => `"${col.name.replaceAll('"', '""')}"`).join(', ')
          state.storage.sql.exec(`SELECT ${selectCols} FROM "${escaped}" LIMIT 1`).toArray()
        }

        return { applied, actualColumns }
      },
    )

    expect(result.applied).toEqual(localMigrations.map((migration) => migration.name))
    const expected = Object.fromEntries(
      Object.entries(env.TEST_LOCAL_MIGRATED_COLUMNS).map(([name, columns]) => [
        name,
        [...columns].sort(byCodeUnit),
      ]),
    )
    expect(result.actualColumns).toEqual(expected)
  })
})

describe('workspace files repository columns', () => {
  it('round-trips every metadata column and cleanup bounds', async () => {
    const {
      insertWorkspaceFile,
      getWorkspaceFile,
      getWorkspaceFileByRequest,
      listWorkspaceFiles,
      setWorkspaceFileState,
      workspaceFileCleanupBounds,
    } = await import('./workspace-files.repository.ts')
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_, state) => {
      const local = await openLocalDb(state.storage)
      const now = Date.now()
      const record = {
        fileId: 'file-1',
        workspaceId: 'ws-1',
        requestId: 'req-1',
        sourceKind: 'work' as const,
        payloadHash: 'hash-1',
        authorAgentId: 'agent-1',
        sourceWorkId: 'work-1',
        sourceMessageId: 'msg-1',
        filename: 'report.txt',
        mediaType: 'text/plain',
        size: 12,
        storageKey: 'workspace-files/ws-1/file-1',
        state: 'ready' as const,
        everReady: true,
        createdAt: now,
        updatedAt: now,
        expiresAt: now + 1000,
      }
      insertWorkspaceFile(local, record)
      expect(getWorkspaceFile(local, 'ws-1', 'file-1')).toEqual(record)
      expect(getWorkspaceFileByRequest(local, 'ws-1', 'work', 'req-1')).toEqual(record)
      expect(listWorkspaceFiles(local, 'ws-1', now, 10)).toEqual([record])
      setWorkspaceFileState(local, 'ws-1', 'file-1', 'deleted', now + 1)
      expect(workspaceFileCleanupBounds(local)).toMatchObject({
        readyAt: null,
        deletedAt: now + 1000,
      })
    })
  })
})
