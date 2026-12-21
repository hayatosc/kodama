import { readdirSync, readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import reylo from 'reylo/vite'
import { defineConfig } from 'vite-plus'
import { nodeTestFiles } from './vitest.node.config.ts'

const migrations = await readD1Migrations(`${import.meta.dirname}/sql/memory/migrations`)
const managementMigrations = await readD1Migrations(
  `${import.meta.dirname}/sql/management/migrations`,
)

function migratedColumns(folder: string): Record<string, string[]> {
  const dir = join(import.meta.dirname, folder)
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort()
  const db = new DatabaseSync(':memory:')
  try {
    for (const file of files) {
      db.exec(readFileSync(join(dir, file), 'utf8'))
    }
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
    const columnsByTable: Record<string, string[]> = {}
    for (const row of tables) {
      const table = row.name
      if (typeof table !== 'string') continue
      const pragma = db.prepare(`PRAGMA table_info("${table.replaceAll('"', '""')}")`).all()
      columnsByTable[table] = pragma.flatMap((col) =>
        typeof col.name === 'string' ? [col.name] : [],
      )
    }
    return columnsByTable
  } finally {
    db.close()
  }
}

const REYLO_SUFFIX = '?reylo'

function reyloWorkerdPlugin(): ReturnType<typeof reylo> {
  const base = reylo()
  return {
    ...base,
    resolveId: {
      order: 'pre',
      filter: { id: base.resolveId.filter.id },
      handler(source, importer) {
        const resolved = base.resolveId.handler(source, importer)
        if (resolved == null) return resolved
        return typeof resolved === 'string' ? `${resolved}${REYLO_SUFFIX}` : resolved
      },
    },
    load: {
      filter: { id: /\.sql(?:\?reylo)?$|embedded-migrations\.[jt]s(?:\?.*)?$/ },
      handler(id) {
        const plain = id.endsWith(REYLO_SUFFIX) ? id.slice(0, -REYLO_SUFFIX.length) : id
        return base.load.handler.call(this, plain)
      },
    },
    shouldTransformCachedModule: {
      order: 'pre',
      handler({ id, meta }) {
        const plain = id.endsWith(REYLO_SUFFIX) ? id.slice(0, -REYLO_SUFFIX.length) : id
        return base.shouldTransformCachedModule.handler.call(this, { id: plain, meta })
      },
    },
    transform: {
      filter: { id: /\.sql(?:\?reylo)?$/ },
      handler(_code, id) {
        const plain = id.endsWith(REYLO_SUFFIX) ? id.slice(0, -REYLO_SUFFIX.length) : id
        return base.transform.handler.call(this, _code, plain)
      },
    },
    configureVitest(context) {
      const key = ({ id }: { id: string }): false | undefined =>
        id.endsWith(REYLO_SUFFIX) ? false : undefined
      if (context.defineCacheKeyGenerator) context.defineCacheKeyGenerator(key)
      else context.experimental_defineCacheKeyGenerator?.(key)
    },
  }
}

export default defineConfig({
  test: {
    name: 'workerd',
    provide: { codeNpmSmoke: process.env.KODAMA_CODE_NPM_SMOKE === '1' },
    include: ['src/**/*.test.ts', 'cli/**/*.test.ts'],
    exclude: nodeTestFiles,
    setupFiles: ['vitest.setup.ts'],
    isolate: false,
    maxWorkers: Math.max(1, Math.min(4, availableParallelism())),
    fsModuleCache: false,
    testTimeout: 15_000,
    expect: { poll: { timeout: 10_000 } },
  },
  plugins: [
    reyloWorkerdPlugin(),
    cloudflareTest({
      config: true,
      miniflare: {
        compatibilityDate: '2026-12-07',
        bindings: {
          HARNESS_COMMIT: '1234567890abcdef1234567890abcdef12345678',
          CREDENTIAL_KEK_V1: 'MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE=',
          TEST_MIGRATIONS: migrations,
          TEST_MIGRATED_COLUMNS: migratedColumns('sql/memory/migrations'),
          TEST_MANAGEMENT_MIGRATIONS: managementMigrations,
          TEST_MANAGEMENT_MIGRATED_COLUMNS: migratedColumns('sql/management/migrations'),
          TEST_LOCAL_MIGRATED_COLUMNS: migratedColumns('sql/durable-object/migrations'),
        },
        workflows: {
          TEST_SETTINGS_MIGRATION: {
            name: 'kodama-agents-settings-migration',
            className: 'SettingsMigration',
          },
        },
        durableObjects: {
          AGENTS: { className: 'Agent', useSQLite: true },
        },
      },
    }),
  ],
})
