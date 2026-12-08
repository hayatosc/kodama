/** Best-effort DO invalidation after a committed credential restriction. @module */
import type { ManagementCall } from '../control-plane/workflows/agents.service.ts'
import { listProviderAgents } from './vault.repository.ts'

/** Await each notification before acknowledging the change; live store checks also protect failed pushes. */
export async function invalidateProvider(call: ManagementCall, provider: string) {
  const rows = await listProviderAgents(call.db, provider).catch(() => [])
  return Promise.all(
    rows.map(async ({ objectName }) => {
      try {
        await call.env.AGENTS.getByName(objectName).invalidateCredentials()
        return true
      } catch {
        return false
      }
    }),
  )
}
