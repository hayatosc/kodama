import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vite-plus/test'
import { localDatabases, migrateLocal } from './migrate.ts'

it('initializes fresh storage and preserves installation settings after another migration', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kodama-migrations-'))
  try {
    await migrateLocal(directory)
    const first = localDatabases(directory)
    try {
      const management = await first.getD1Database('MANAGEMENT_DB')
      const memory = await first.getD1Database('MEMORY_DB')
      const settings = await management
        .prepare('SELECT key, value_json AS valueJson FROM system_settings')
        .all()
      const records = await memory.prepare('SELECT id FROM memory_records').all()
      expect(settings.results).toEqual([])
      expect(records.results).toEqual([])
      await management
        .prepare('INSERT INTO system_settings (key, value_json) VALUES (?, ?)')
        .bind('install_id', '"existing"')
        .run()
    } finally {
      await first.dispose()
    }
    await migrateLocal(directory)
    const reopened = localDatabases(directory)
    try {
      const management = await reopened.getD1Database('MANAGEMENT_DB')
      const settings = await management
        .prepare('SELECT key, value_json AS valueJson FROM system_settings')
        .all()
      expect(settings.results).toEqual([{ key: 'install_id', valueJson: '"existing"' }])
    } finally {
      await reopened.dispose()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 30_000)

it.each([
  { mode: 'retained', expected: 'seed' },
  { mode: 'renamed', expected: 'seed' },
  { mode: 'reassigned', expected: 'other' },
  { mode: 'deleted', expected: 'other' },
] as const)(
  'migrates a $mode main agent without changing identities or settings',
  ({ mode, expected }) => {
    const folder = join(import.meta.dirname, '../sql/management/migrations')
    const migration = '0013_main_agent.sql'
    const db = new DatabaseSync(':memory:')
    try {
      for (const name of readdirSync(folder)
        .filter((file) => file.endsWith('.sql') && file < migration)
        .sort()) {
        db.exec(readFileSync(join(folder, name), 'utf8'))
      }
      const ids = {
        seed: '019bf000-0000-7000-a000-000000000001',
        other: '019bf000-0000-7000-a000-000000000002',
      }
      const insert = db.prepare(`INSERT INTO agents
      (agent_id,object_name,kind,display_name,slug,status,current_version,created_at,updated_at)
      VALUES (?,?,'working','同じ名前',?,?,1,?,?)`)
      insert.run(
        ids.seed,
        ids.seed,
        mode === 'retained' || mode === 'deleted' ? 'assistant' : 'old-name',
        mode === 'deleted' ? 'deleted' : 'active',
        1,
        1,
      )
      insert.run(ids.other, ids.other, mode === 'reassigned' ? 'assistant' : null, 'active', 2, 2)
      db.prepare(
        "INSERT INTO audit_log (op_id,at,source,action,target_kind,target_id,detail_json) VALUES ('agent.create:installation:seed',1,'system','agent.create','agent',?,'{}')",
      ).run(ids.seed)
      db.prepare(
        "INSERT INTO agent_config_versions (agent_id,version,settings_json,schema_version,source,created_at) VALUES (?,1,?,1,'operator',1)",
      ).run(ids.seed, '{"systemPrompt":"Original"}')
      db.prepare(
        "INSERT INTO system_settings (key,value_json) VALUES ('install_id',?),('consistency_report',?)",
      ).run('"install"', '{"seen":2}')
      db.exec(readFileSync(join(folder, migration), 'utf8'))
      const settings = db.prepare('SELECT key,value_json FROM system_settings ORDER BY key').all()
      expect(settings).toEqual([
        { key: 'consistency_report', value_json: '{"seen":2}' },
        { key: 'install_id', value_json: '"install"' },
        { key: 'main_agent_id', value_json: JSON.stringify(ids[expected]) },
      ])
      expect(
        db.prepare('SELECT agent_id,object_name,display_name FROM agents ORDER BY agent_id').all(),
      ).toEqual(
        Object.values(ids).map((id) => ({
          agent_id: id,
          object_name: id,
          display_name: '同じ名前',
        })),
      )
      expect(
        db
          .prepare('SELECT settings_json FROM agent_config_versions WHERE agent_id=?')
          .get(ids.seed),
      ).toEqual({ settings_json: '{"systemPrompt":"Original"}' })
      expect(
        db
          .prepare('PRAGMA table_info(agents)')
          .all()
          .map((row) => row.name),
      ).not.toContain('slug')
      expect(
        db
          .prepare('PRAGMA index_list(agents)')
          .all()
          .map((row) => row.name),
      ).not.toContain('agents_slug_unique')
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {
      db.close()
    }
  },
)
