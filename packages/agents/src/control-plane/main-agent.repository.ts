import type { ManagementDb } from './db.ts'
import type { MainAgentState } from '../protocol.ts'
import { prepareQuery } from '../lib/reylo.ts'
import { auditByOpId } from './audit.service.ts'
import { queries } from './queries/index.ts'
import { findAgentById } from './registry.repository.ts'

export interface MainAgentRow {
  agentId: string
  updatedAt: number
  generation: number
}

export async function mainAgentRow(db: ManagementDb): Promise<MainAgentRow | undefined> {
  const row = await queries.getMainAgent.run(db)
  return row ?? undefined
}

export async function ensureMainAgent(db: ManagementDb, now: number): Promise<string | undefined> {
  const existing = await mainAgentRow(db)
  if (existing !== undefined) return existing.agentId
  const seedAudit = await auditByOpId(db, 'agent.create:installation:seed')
  if (seedAudit === undefined) return undefined
  await queries.insertMainAgentIfAbsent.run(db, {
    agentId: seedAudit.targetId,
    updatedAt: now,
  })
  return (await mainAgentRow(db))?.agentId
}

export async function resolveMainAgent(db: ManagementDb, now: number): Promise<string | undefined> {
  const state = await mainAgentState(db, now)
  return state.agentId
}

export async function mainAgentState(db: ManagementDb, now: number): Promise<MainAgentState> {
  await ensureMainAgent(db, now)
  const row = await mainAgentRow(db)
  if (row === undefined) return { generation: 0 }
  const agent = await findAgentById(db, row.agentId)
  const visible =
    agent !== undefined &&
    agent.kind === 'working' &&
    agent.status !== 'deleting' &&
    agent.status !== 'deleted'
      ? row.agentId
      : undefined
  return {
    ...(visible === undefined ? {} : { agentId: visible }),
    generation: row.generation,
    updatedAt: row.updatedAt,
  }
}

export async function activeMainAgent(
  db: ManagementDb,
  agentId: string,
  now: number,
): Promise<{ agentId: string; generation: number } | undefined> {
  let row = await queries.getMainAgentPermission.run(db, { agentId })
  if (row === null) {
    await ensureMainAgent(db, now)
    row = await queries.getMainAgentPermission.run(db, { agentId })
  }
  if (row === null || row.kind !== 'working' || row.status !== 'active') return undefined
  return { agentId: row.agentId, generation: row.generation }
}

export async function isMainAgent(
  db: ManagementDb,
  agentId: string,
  now: number,
): Promise<boolean> {
  return (await activeMainAgent(db, agentId, now)) !== undefined
}

export function insertMainAgentIfAbsentStatement(
  db: ManagementDb,
  agentId: string,
  updatedAt: number,
): D1PreparedStatement {
  return prepareQuery(db, queries.insertMainAgentIfAbsent, { agentId, updatedAt })
}

export async function setMainAgent(
  db: ManagementDb,
  request: { agentId: string; expectedAgentId?: string; expectedGeneration: number },
  now: number,
): Promise<MainAgentState & { status: 'applied' | 'conflict' }> {
  await ensureMainAgent(db, now)
  const current = await mainAgentRow(db)
  if (current === undefined) {
    if (request.expectedGeneration !== 0) {
      return { status: 'conflict', generation: 0 }
    }
    const inserted = await queries.insertMainAgentInitial.run(db, {
      agentId: request.agentId,
      updatedAt: now,
    })
    const row = inserted ?? undefined
    if (row === undefined) return { status: 'conflict', generation: 0 }
    return {
      status: 'applied',
      agentId: row.agentId,
      generation: row.generation,
      updatedAt: row.updatedAt,
    }
  }
  if (
    request.expectedGeneration !== current.generation ||
    (request.expectedAgentId !== undefined && request.expectedAgentId !== current.agentId)
  ) {
    return { status: 'conflict', ...(await mainAgentState(db, now)) }
  }
  const updated = await queries.updateMainAgent.run(db, {
    agentId: request.agentId,
    updatedAt: now,
    expectedAgentId: current.agentId,
    expectedGeneration: current.generation,
  })
  const row = updated ?? undefined
  if (row === undefined) {
    return { status: 'conflict', ...(await mainAgentState(db, now)) }
  }
  return {
    status: 'applied',
    agentId: row.agentId,
    generation: row.generation,
    updatedAt: row.updatedAt,
  }
}
