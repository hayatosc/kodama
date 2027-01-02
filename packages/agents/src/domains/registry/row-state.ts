import type { AgentRow } from './db.ts'

export function isRemoved(row: Pick<AgentRow, 'status'>): boolean {
  return row.status === 'deleting' || row.status === 'deleted'
}

export function assertNotRemoved(row: Pick<AgentRow, 'agentId' | 'status'>): void {
  if (isRemoved(row)) throw new Error(`agent_unavailable: ${row.agentId} is ${row.status}`)
}
