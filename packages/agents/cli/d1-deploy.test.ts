import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vite-plus/test'

const root = join(import.meta.dirname, '..')

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8').replaceAll(/,(\s*[}\]])/g, '$1'))
}

function stringField(value: unknown, key: string): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const field = Object.entries(value).find(([name]) => name === key)?.[1]
  return typeof field === 'string' ? field : undefined
}

it('applies both D1 databases by name before cf deploy', () => {
  const pkg = readJson(join(root, 'package.json'))
  const scripts =
    typeof pkg === 'object' && pkg !== null && 'scripts' in pkg ? pkg.scripts : undefined
  expect(stringField(scripts, 'deploy')).toBe(
    'pnpm db:prepare && wrangler d1 migrations apply MANAGEMENT_DB --remote --config wrangler.d1.jsonc && wrangler d1 migrations apply MEMORY_DB --remote --config wrangler.d1.jsonc && cf deploy',
  )

  const config = readJson(join(root, 'wrangler.d1.jsonc'))
  const databases =
    typeof config === 'object' &&
    config !== null &&
    'd1_databases' in config &&
    Array.isArray(config.d1_databases)
      ? config.d1_databases
      : []
  expect(
    databases.map((database) => ({
      binding: stringField(database, 'binding'),
      database_name: stringField(database, 'database_name'),
      migrations_dir: stringField(database, 'migrations_dir'),
    })),
  ).toEqual([
    {
      binding: 'MANAGEMENT_DB',
      database_name: 'kodama-management',
      migrations_dir: 'sql/management/migrations',
    },
    {
      binding: 'MEMORY_DB',
      database_name: 'kodama-memory',
      migrations_dir: 'sql/memory/migrations',
    },
  ])
  expect(JSON.stringify(config)).not.toMatch(/database_id/)

  const management = readdirSync(join(root, 'sql/management/migrations'))
  expect(management).toContain('0000_init.sql')
  expect(management).toContain('0010_provider_search_models.sql')
  expect(readdirSync(join(root, 'sql/memory/migrations'))).toContain('0000_init.sql')
})
