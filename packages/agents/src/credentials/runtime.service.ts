/** Agent-local credential resolution through the live management database. @module */
import { managementDb } from '../control-plane/db.ts'
import { CALLING_STATUSES } from '../control-plane/lifecycle.ts'
import { agentRowByObjectName } from '../control-plane/registry.service.ts'
import type { AgentEnv } from '../env.ts'
import type { AgentSettings } from '../protocol.ts'
import { createCredentialStore } from './store.service.ts'

/**
 * Working and dedicated agents resolve the registry ID through the same store, and only while the
 * registry lets the agent make external calls.
 */
export function agentCredentialStore(
  env: AgentEnv,
  objectName: () => string,
  settings: () => Promise<AgentSettings | undefined>,
) {
  const db = managementDb(env.MANAGEMENT_DB)
  return createCredentialStore(
    db,
    async () => {
      const row = await agentRowByObjectName(db, objectName())
      if (!row) throw new Error('credential_unavailable: agent is not registered')
      // The registry is read on every resolution, so a pause, archive, or delete whose stop has
      // not reached the object yet still refuses its next model request.
      if (!CALLING_STATUSES.includes(row.status))
        throw new Error(`credential_unavailable: agent is ${row.status}`)
      return row.agentId
    },
    settings,
    () => env.CREDENTIAL_KEK_V1,
  )
}
