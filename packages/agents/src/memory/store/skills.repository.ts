import { parseEnum, prepareQuery } from '../../lib/reylo.ts'
import { SKILL_LIST_LIMIT, type VisibleSkill } from '../skills.ts'
import { agentScope } from './db.ts'
import { newScopeRevision } from './statements.repository.ts'
import type { MemoryDb } from './db.ts'
import { queries } from './queries/index.ts'

export const SKILL_STATUSES = ['active', 'archived'] as const
export type SkillStatus = (typeof SKILL_STATUSES)[number]

export interface Skill {
  agentId: string
  name: string
  description: string
  body: string
  status: SkillStatus
  evidence: string
  revision: number
  useCount: number
  lastUsedAt: number | null
  createdAt: number
  updatedAt: number
}

function parseSkill(row: {
  agentId: string
  name: string
  description: string
  body: string
  status: string
  evidence: string
  revision: number
  useCount: number
  lastUsedAt: number | null
  createdAt: number
  updatedAt: number
}): Skill {
  return {
    ...row,
    status: parseEnum(SKILL_STATUSES, row.status, 'skill status'),
  }
}

export async function readSkill(
  db: MemoryDb,
  agentId: string,
  name: string,
): Promise<Skill | undefined> {
  const row = await queries.getSkill.run(db, { agentId, name })
  return row === null ? undefined : parseSkill(row)
}

export async function listSkills(db: MemoryDb, agentId: string, cursor = '') {
  const rows = await queries.listSkills.run(db, { agentId, cursor, limit: SKILL_LIST_LIMIT + 1 })
  return rows.map((row) => ({
    ...row,
    status: parseEnum(SKILL_STATUSES, row.status, 'skill status'),
  }))
}

export async function listVisibleSkillRows(
  db: MemoryDb,
  agentId: string,
  limit: number,
): Promise<VisibleSkill[]> {
  return queries.listVisibleSkills.run(db, { agentId, limit })
}

export async function incrementSkillUse(
  db: MemoryDb,
  params: { agentId: string; name: string; lastUsedAt: number },
): Promise<string | undefined> {
  const [, used] = await db.batch<{ body: string }>([
    prepareQuery(db, queries.updateSkillSelectionRevision, {
      ...params,
      scope: agentScope(params.agentId),
      revision: newScopeRevision(),
      cutoffOffset: SKILL_LIST_LIMIT - 1,
    }),
    prepareQuery(db, queries.updateIncrementSkillUse, params),
  ])
  return used?.results[0]?.body
}

export function insertSkillStatement(
  db: MemoryDb,
  params: {
    agentId: string
    name: string
    description: string
    body: string
    status: SkillStatus
    evidence: string
    createdAt: number
    updatedAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertSkill, params)
}

export function updateSkillStatement(
  db: MemoryDb,
  params: {
    agentId: string
    name: string
    description: string
    body: string
    evidence: string
    status: SkillStatus
    updatedAt: number
    nextRevision: number
    revision: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateSkill, params)
}

export function updateSkillStatusStatement(
  db: MemoryDb,
  params: {
    agentId: string
    name: string
    status: SkillStatus
    nextRevision: number
    revision: number
    updatedAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateSkillStatus, params)
}

export function skillCurationFence(
  db: MemoryDb,
  params: { agentId: string; name: string; revision: number; before: number },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertSkillCurationFence, params)
}

export async function listStaleSkills(
  db: MemoryDb,
  before: number,
  limit: number,
): Promise<Skill[]> {
  return (await queries.listStaleSkills.run(db, { before, limit })).map(parseSkill)
}
