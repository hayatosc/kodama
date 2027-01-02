export type ConsistencyCheck =
  | 'credential_status'
  | 'coverage'
  | 'stuck_purge'
  | 'orphan_memory'
  | 'version_drift'

export interface ConsistencyFinding {
  check: ConsistencyCheck
  agentId: string
  credentialId?: string
  detail: string
  facts?: ConsistencyFacts
  action: 'reported' | 'resumed' | 'repushed'
}

export interface ConsistencyFacts {
  provider?: string
  credentialStatus?: 'needs_reauth'
  purgeFrom?: 'management' | 'memory' | 'archive' | 'object' | 'done'
  purgeTo?: 'management' | 'memory' | 'archive' | 'object' | 'done' | 'deleted'
  heldBy?: 'lease' | 'stop' | 'usage' | 'memory_job'
  agentStatus?: 'unregistered' | 'deleted'
  appliedVersion?: number
  currentVersion?: number
  repush?: { state: 'applied' | 'pending' | 'stale' | 'failed'; appliedVersion: number }
  failure?: string
}

export interface ConsistencyReport {
  startedAt: number
  finishedAt: number
  complete: boolean
  failed: ConsistencyCheck[]
  counts: Record<ConsistencyCheck, number>
  findings: ConsistencyFinding[]
}
