/**
 * Agent lifecycle states: what each state lets an agent do. The registry's
 * `agents.status` is the source; each object holds a copy, taken through `Agent.syncStatus`.
 *
 * @see docs/agents.md — Lifecycle
 *
 * @module
 */
import type { AgentStatus } from '../protocol.ts'

/** The state an object took from the registry, and the version of the row it came from. */
export interface HeldStatus {
  status: AgentStatus
  updatedAt: number
}

/** What a public call wants to do with an agent. */
export type AgentUse = 'chat' | 'read'

/** The states that admit each use through `AgentService`. */
export const ADMITTED_STATUSES: Readonly<Record<AgentUse, readonly AgentStatus[]>> = {
  chat: ['active'],
  read: ['active', 'pausing', 'paused', 'archived'],
}

/**
 * The states in which an object may make external calls: model requests, tool calls, and messages
 * to other agents. Any other state stops the next such call, even in the middle of a turn.
 */
export const CALLING_STATUSES: readonly AgentStatus[] = ['provisioning', 'active']

/** The moves each state allows; `docs/agents.md` — Lifecycle has the same table. */
export const LIFECYCLE_MOVES: Readonly<Record<AgentStatus, readonly AgentStatus[]>> = {
  provisioning: ['active', 'deleting'],
  active: ['pausing', 'archived', 'deleting'],
  pausing: ['paused', 'active'],
  paused: ['active', 'archived', 'deleting'],
  archived: ['active', 'deleting'],
  deleting: ['deleted'],
  deleted: [],
}

/** Whether an agent in `from` may move to `to`. */
export function canMove(from: AgentStatus, to: AgentStatus): boolean {
  return LIFECYCLE_MOVES[from].includes(to)
}
