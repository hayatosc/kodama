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
      const applied = await management
        .prepare('SELECT name FROM d1_migrations ORDER BY name')
        .all<{ name: string }>()
      const searchModels = await management
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'provider_search_models'",
        )
        .all<{ name: string }>()
      expect(settings.results).toEqual([{ key: 'install_id', valueJson: '"existing"' }])
      const names = applied.results.flatMap((row: { name?: unknown }) =>
        typeof row.name === 'string' ? [row.name] : [],
      )
      const tables = searchModels.results.flatMap((row: { name?: unknown }) =>
        typeof row.name === 'string' ? [row.name] : [],
      )
      expect(names).toContain('0010_provider_search_models.sql')
      expect(tables).toEqual(['provider_search_models'])
    } finally {
      await reopened.dispose()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 30_000)
