import type { AgentStatus } from '../../protocol.ts'

export interface HeldStatus {
  status: AgentStatus
  updatedAt: number
}

export type AgentUse = 'chat' | 'read'

export const ADMITTED_STATUSES: Readonly<Record<AgentUse, readonly AgentStatus[]>> = {
  chat: ['active'],
  read: ['active', 'pausing', 'paused', 'archived'],
}

export const CALLING_STATUSES: readonly AgentStatus[] = ['provisioning', 'active']

export const LIFECYCLE_MOVES: Readonly<Record<AgentStatus, readonly AgentStatus[]>> = {
  provisioning: ['active', 'deleting'],
  active: ['pausing', 'archived', 'deleting'],
  pausing: ['paused', 'active'],
  paused: ['active', 'archived', 'deleting'],
  archived: ['active', 'deleting'],
  deleting: ['deleted'],
  deleted: [],
}

export function canMove(from: AgentStatus, to: AgentStatus): boolean {
  return LIFECYCLE_MOVES[from].includes(to)
}
