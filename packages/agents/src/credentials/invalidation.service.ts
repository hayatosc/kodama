import type { ManagementCall } from '../control-plane/workflows/agents.service.ts'
import { listProviderAgents } from './vault.repository.ts'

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
