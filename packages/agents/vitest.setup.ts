/**
 * Starts every test file from empty storage while the workerd project shares one runtime and
 * module graph between files (`isolate: false`); see docs/testing.md — Shared workerd runtime.
 *
 * @module
 */
import { applyD1Migrations, runInDurableObject } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterAll, vi } from 'vite-plus/test'
// pi-ai imports a model API on its first request. Under the module runner that import is a Vite
// fetch, slow under host load; loading it here keeps it out of each file's first turn, whose
// answer wait it otherwise spends.
import '@earendil-works/pi-ai/api/openai-responses'
import { MEMORY_AGENT_NAME } from './src/memory/jobs.ts'
import { forgetSeed } from './src/testing/management.ts'
import { stopAgentObject } from './src/testing/rpc.ts'

declare global {
  namespace Cloudflare {
    interface Env {
      /** Migrations read by vitest.worker.config.ts; applied once, then skipped as already applied. */
      TEST_MIGRATIONS: D1Migration[]
      /** Columns per table in the SQL migrations, read by vitest.worker.config.ts. */
      TEST_MIGRATED_COLUMNS: Record<string, string[]>
      TEST_LOCAL_MIGRATED_COLUMNS: Record<string, string[]>
      TEST_MANAGEMENT_MIGRATIONS: D1Migration[]
      TEST_MANAGEMENT_MIGRATED_COLUMNS: Record<string, string[]>
    }
  }
}

/** Delete every row of the database's user tables, checking foreign keys only at the end. */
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

/** Delete every object of the archive bucket. */
async function clearArchive(): Promise<void> {
  for (let listed = await env.ARCHIVE.list(); ;) {
    if (listed.objects.length > 0) await env.ARCHIVE.delete(listed.objects.map(({ key }) => key))
    if (!listed.truncated) return
    listed = await env.ARCHIVE.list({ cursor: listed.cursor })
  }
}

/**
 * Clear the memory agent, the one object every file addresses by the same name: delete its storage
 * and end its background work, since its job drain lives in memory. Working agents need nothing:
 * tests address them by fresh UUIDs, and with D1 emptied first an alarm one of them left behind
 * finds no registry row or credential.
 */
async function clearMemoryAgent(attempts = 3): Promise<void> {
  try {
    await runInDurableObject(env.AGENTS.getByName(MEMORY_AGENT_NAME), (_, state) =>
      state.storage.deleteAll(),
    )
  } catch (error) {
    // An object still being reset rejects the call; a new stub reaches the next instance.
    const reset = error instanceof Error && 'durableObjectReset' in error
    if (!reset || attempts <= 1) throw error
    return clearMemoryAgent(attempts - 1)
  }
  await stopAgentObject(MEMORY_AGENT_NAME)
}

// `reset()` from cloudflare:test is not used: it leaves SQLite-backed object storage and D1 intact.
// `abortAllDurableObjects()` is not used either: alarms of objects created afterwards stopped
// firing after it.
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
