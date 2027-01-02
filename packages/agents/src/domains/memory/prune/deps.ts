import type { Harness } from '@earendil-works/pi-durable'
import type { AgentEnv } from '../../../env.ts'
import type { LocalDb } from '../../object-storage/db.ts'

export type PruneOutcome = 'nothing' | 'deferred' | 'pruned'

export interface PruneDeps {
  storage: DurableObjectStorage
  env: Pick<AgentEnv, 'MEMORY_DB' | 'ARCHIVE' | 'AGENTS'>
  agentId: () => string
  local: () => Promise<LocalDb>
  harness: () => Promise<Harness>
  exclusive: (check: (harness: Harness) => Promise<boolean>, mutate: () => void) => Promise<boolean>
  archive: boolean
  extracts: () => Promise<boolean>
  enqueueIfExtracting: (job: unknown) => Promise<unknown>
  afterState?: (state: string) => Promise<void>
  now?: () => number
}
