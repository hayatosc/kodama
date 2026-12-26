import { managementDb, type AgentRow } from '../control-plane/db.ts'
import { CALLING_STATUSES } from '../control-plane/lifecycle-rules.ts'
import { agentRowByObjectName } from '../control-plane/registry.service.ts'
import type { AgentEnv } from '../env.ts'
import { createCredentialStore } from './store.service.ts'

export function agentCredentialStore(
  env: AgentEnv,
  objectName: () => string,
  observe?: (agent: AgentRow) => void,
) {
  const db = managementDb(env.MANAGEMENT_DB)
  return createCredentialStore(
    db,
    async () => {
      const row = await agentRowByObjectName(db, objectName())
      if (!row) throw new Error('credential_unavailable: agent is not registered')
      if (!CALLING_STATUSES.includes(row.status))
        throw new Error(`credential_unavailable: agent is ${row.status}`)
      observe?.(row)
      return row.agentId
    },
    () => env.CREDENTIAL_KEK_V1,
  )
}
