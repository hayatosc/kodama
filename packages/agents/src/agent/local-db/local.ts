import m0000 from '../../../sql/durable-object/migrations/0000_init.sql?raw'
import m0001 from '../../../sql/durable-object/migrations/0001_promote_recurring_followups.sql?raw'
import m0002 from '../../../sql/durable-object/migrations/0002_outbox_receipts.sql?raw'
import m0003 from '../../../sql/durable-object/migrations/0003_remember_claims.sql?raw'
import m0004 from '../../../sql/durable-object/migrations/0004_approval_resume.sql?raw'
import m0005 from '../../../sql/durable-object/migrations/0005_agent_permissions.sql?raw'
import m0006 from '../../../sql/durable-object/migrations/0006_background_retained.sql?raw'
import m0007 from '../../../sql/durable-object/migrations/0007_schedule_budget.sql?raw'
import m0008 from '../../../sql/durable-object/migrations/0008_contact_wakes.sql?raw'
import m0009 from '../../../sql/durable-object/migrations/0009_agent_avatar.sql?raw'
import m0010 from '../../../sql/durable-object/migrations/0010_compacted_attachments.sql?raw'
import m0011 from '../../../sql/durable-object/migrations/0011_workspace.sql?raw'
import m0012 from '../../../sql/durable-object/migrations/0012_workspace_messages.sql?raw'
import m0013 from '../../../sql/durable-object/migrations/0013_workspace_partial.sql?raw'
import m0014 from '../../../sql/durable-object/migrations/0014_workspace_rounds.sql?raw'
import m0016 from '../../../sql/durable-object/migrations/0016_workspace_turn_roles.sql?raw'
import m0017 from '../../../sql/durable-object/migrations/0017_workspace_routing.sql?raw'
import m0018 from '../../../sql/durable-object/migrations/0018_workspace_extraction.sql?raw'
import m0019 from '../../../sql/durable-object/migrations/0019_workspace_message_context.sql?raw'
import m0020 from '../../../sql/durable-object/migrations/0020_workspace_work_links.sql?raw'
import m0021 from '../../../sql/durable-object/migrations/0021_workspace_work_link_generation.sql?raw'
import m0022 from '../../../sql/durable-object/migrations/0022_workspace_work_report_receipts.sql?raw'
import m0023 from '../../../sql/durable-object/migrations/0023_workspace_files.sql?raw'
import m0024 from '../../../sql/durable-object/migrations/0024_workspace_file_ever_ready.sql?raw'
import m0025 from '../../../sql/durable-object/migrations/0025_work_schedules.sql?raw'
import m0026 from '../../../sql/durable-object/migrations/0026_daily_schedule_budget.sql?raw'
import m0027 from '../../../sql/durable-object/migrations/0027_workspace_message_files.sql?raw'
import m0028 from '../../../sql/durable-object/migrations/0028_artifact_trash.sql?raw'

export type LocalDb = DurableObjectStorage

export const localMigrations = [
  { name: '0000_init.sql', sql: m0000 },
  { name: '0001_promote_recurring_followups.sql', sql: m0001 },
  { name: '0002_outbox_receipts.sql', sql: m0002 },
  { name: '0003_remember_claims.sql', sql: m0003 },
  { name: '0004_approval_resume.sql', sql: m0004 },
  { name: '0005_agent_permissions.sql', sql: m0005 },
  { name: '0006_background_retained.sql', sql: m0006 },
  { name: '0007_schedule_budget.sql', sql: m0007 },
  { name: '0008_contact_wakes.sql', sql: m0008 },
  { name: '0009_agent_avatar.sql', sql: m0009 },
  { name: '0010_compacted_attachments.sql', sql: m0010 },
  { name: '0011_workspace.sql', sql: m0011 },
  { name: '0012_workspace_messages.sql', sql: m0012 },
  { name: '0013_workspace_partial.sql', sql: m0013 },
  { name: '0014_workspace_rounds.sql', sql: m0014 },
  { name: '0016_workspace_turn_roles.sql', sql: m0016 },
  { name: '0017_workspace_routing.sql', sql: m0017 },
  { name: '0018_workspace_extraction.sql', sql: m0018 },
  { name: '0019_workspace_message_context.sql', sql: m0019 },
  { name: '0020_workspace_work_links.sql', sql: m0020 },
  { name: '0021_workspace_work_link_generation.sql', sql: m0021 },
  { name: '0022_workspace_work_report_receipts.sql', sql: m0022 },
  { name: '0023_workspace_files.sql', sql: m0023 },
  { name: '0024_workspace_file_ever_ready.sql', sql: m0024 },
  { name: '0025_work_schedules.sql', sql: m0025 },
  { name: '0026_daily_schedule_budget.sql', sql: m0026 },
  { name: '0027_workspace_message_files.sql', sql: m0027 },
  { name: '0028_artifact_trash.sql', sql: m0028 },
] as const

export const LOCAL_MIGRATIONS_TABLE = '_kodama_migrations'

export function openLocalDb(storage: DurableObjectStorage): Promise<LocalDb> {
  storage.transactionSync(() => {
    storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS "${LOCAL_MIGRATIONS_TABLE}" (
        name TEXT PRIMARY KEY NOT NULL,
        applied_at INTEGER NOT NULL
      )`,
    )
    const applied = new Set(
      storage.sql
        .exec<{ name: string }>(`SELECT name FROM "${LOCAL_MIGRATIONS_TABLE}"`)
        .toArray()
        .map((row) => row.name),
    )
    for (const migration of localMigrations) {
      if (applied.has(migration.name)) continue
      storage.sql.exec(migration.sql)
      storage.sql.exec(
        `INSERT INTO "${LOCAL_MIGRATIONS_TABLE}" (name, applied_at) VALUES (?, ?)`,
        migration.name,
        Date.now(),
      )
    }
  })
  return Promise.resolve(storage)
}
