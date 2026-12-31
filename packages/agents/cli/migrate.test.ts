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

it('drops agent slugs without changing identities or settings', () => {
  const folder = join(import.meta.dirname, '../sql/management/migrations')
  const migration = '0019_drop_agent_slug.sql'
  const db = new DatabaseSync(':memory:')
  try {
    for (const name of readdirSync(folder)
      .filter((file) => file.endsWith('.sql') && file < migration)
      .sort()) {
      db.exec(readFileSync(join(folder, name), 'utf8'))
    }
    const ids = ['019bf000-0000-7000-a000-000000000001', '019bf000-0000-7000-a000-000000000002']
    const insert = db.prepare(`INSERT INTO agents
      (agent_id,object_name,kind,display_name,slug,status,current_version,created_at,updated_at)
      VALUES (?,?,'working','同じ名前',?,'active',1,1,1)`)
    ids.forEach((id, i) => insert.run(id, id, ['assistant', null][i] ?? null))
    db.prepare('INSERT INTO main_agent (singleton,agent_id,updated_at) VALUES (1,?,1)').run(
      ids[1] ?? '',
    )
    db.prepare(
      "INSERT INTO agent_config_versions (agent_id,version,settings_json,schema_version,source,created_at) VALUES (?,1,?,1,'operator',1)",
    ).run(ids[0] ?? '', '{"systemPrompt":"Original"}')
    db.exec(readFileSync(join(folder, migration), 'utf8'))
    expect(
      db.prepare('SELECT agent_id,object_name,display_name FROM agents ORDER BY agent_id').all(),
    ).toEqual(ids.map((id) => ({ agent_id: id, object_name: id, display_name: '同じ名前' })))
    expect(db.prepare('SELECT agent_id FROM main_agent').all()).toEqual([{ agent_id: ids[1] }])
    expect(db.prepare('SELECT settings_json FROM agent_config_versions').all()).toEqual([
      { settings_json: '{"systemPrompt":"Original"}' },
    ])
    const names = (pragma: string) =>
      db
        .prepare(`PRAGMA ${pragma}(agents)`)
        .all()
        .map((row) => row.name)
    expect(names('table_info')).not.toContain('slug')
    expect(names('index_list')).not.toContain('agents_slug_unique')
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    db.close()
  }
})
