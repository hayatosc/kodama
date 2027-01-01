import { applyD1Migrations, reset, runInDurableObject } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterAll, vi } from 'vite-plus/test'
import '@earendil-works/pi-ai/api/openai-responses'
import { MEMORY_AGENT_NAME } from './src/domains/memory/jobs.ts'
import { forgetSeed } from './src/testing/management.ts'
import { stopAgentObject } from './src/testing/rpc.ts'

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_SETTINGS_MIGRATION: Workflow
      TEST_MIGRATIONS: D1Migration[]
      TEST_MIGRATED_COLUMNS: Record<string, string[]>
      TEST_LOCAL_MIGRATED_COLUMNS: Record<string, string[]>
      TEST_MANAGEMENT_MIGRATIONS: D1Migration[]
      TEST_MANAGEMENT_MIGRATED_COLUMNS: Record<string, string[]>
    }
  }
}

async function clearTables(database: D1Database): Promise<void> {
  const { results } = await database
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations'",
    )
    .all<{ name: string }>()
  const deletes = results.map(({ name }) =>
    database.prepare(`DELETE FROM "${name.replaceAll('"', '""')}"`),
  )
  await database.batch([database.prepare('PRAGMA defer_foreign_keys = on'), ...deletes])
}

async function clearArchive(): Promise<void> {
  for (let listed = await env.ARCHIVE.list(); ;) {
    if (listed.objects.length > 0) await env.ARCHIVE.delete(listed.objects.map(({ key }) => key))
    if (!listed.truncated) return
    listed = await env.ARCHIVE.list({ cursor: listed.cursor })
  }
}

async function clearMemoryAgent(attempts = 3): Promise<void> {
  try {
    await runInDurableObject(env.AGENTS.getByName(MEMORY_AGENT_NAME), (_, state) =>
      state.storage.deleteAll(),
    )
  } catch (error) {
    const reset = error instanceof Error && 'durableObjectReset' in error
    if (!reset || attempts <= 1) throw error
    return clearMemoryAgent(attempts - 1)
  }
  await stopAgentObject(MEMORY_AGENT_NAME)
}

await reset()
await applyD1Migrations(env.MEMORY_DB, env.TEST_MIGRATIONS)
await applyD1Migrations(env.MANAGEMENT_DB, env.TEST_MANAGEMENT_MIGRATIONS)
await clearTables(env.MEMORY_DB)
await clearTables(env.MANAGEMENT_DB)
await clearArchive()
await clearMemoryAgent()
forgetSeed()

afterAll(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
