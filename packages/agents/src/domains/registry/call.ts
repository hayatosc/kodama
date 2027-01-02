import type { Models } from '@earendil-works/pi-ai'
import type { AgentEnv, MemoryModelEnv } from '../../env.ts'
import type { ManagementDb } from './db.ts'

export type ManagementEnv = Pick<AgentEnv, 'AGENTS' | 'MANAGEMENT_DB'> & MemoryModelEnv

export interface ManagementCall {
  env: ManagementEnv
  db: ManagementDb
  models: Models
  source: 'operator' | 'system'
  now: number
}
