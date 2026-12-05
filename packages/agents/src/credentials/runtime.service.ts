/** Agent-local credential resolution through the live management database. @module */
import { managementDb } from '../control-plane/db.ts'
import { agentRowByObjectName } from '../control-plane/registry.service.ts'
import type { AgentEnv } from '../env.ts'
import { createCredentialStore } from './store.service.ts'

/** Working and dedicated agents resolve the registry ID through the same store. */
export function agentCredentialStore(env: AgentEnv, objectName: () => string) {
  const db = managementDb(env.MANAGEMENT_DB)
  return createCredentialStore(
    db,
    async () => {
      const row = await agentRowByObjectName(db, objectName())
      if (!row) throw new Error('credential_unavailable: agent is not registered')
      return row.agentId
    },
    () => env.CREDENTIAL_KEK_V1,
  )
}
