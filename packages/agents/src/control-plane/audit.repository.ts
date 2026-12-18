import { parseEnum, prepareQuery } from '../lib/reylo.ts'
import type { AuditQuery } from '../protocol.ts'
import { AUDIT_TARGETS, MANAGEMENT_SOURCES } from './db.ts'
import type { ManagementDb } from './db.ts'
import { queries } from './queries/index.ts'

export interface AuditEntry {
  opId: string
  at: number
  source: 'operator' | 'system'
  action: string
  targetKind: 'agent' | 'system'
  targetId: string
  detail?: Record<string, string | number | boolean | null | string[] | undefined>
}

function auditParams(entry: AuditEntry) {
  return {
    opId: entry.opId,
    at: entry.at,
    source: entry.source,
    action: entry.action,
    targetKind: entry.targetKind,
    targetId: entry.targetId,
    detailJson: JSON.stringify(entry.detail ?? {}),
  }
}

export function auditStatement(db: ManagementDb, entry: AuditEntry): D1PreparedStatement {
  return prepareQuery(db, queries.insertAudit, auditParams(entry))
}

export function auditIgnoreStatement(db: ManagementDb, entry: AuditEntry): D1PreparedStatement {
  return prepareQuery(db, queries.insertAuditIgnore, auditParams(entry))
}

export async function listAuditRows(db: ManagementDb, query: AuditQuery & { limit: number }) {
  return queries.listAudit.run(db, {
    targetId: query.targetId || null,
    action: query.action || null,
    source: query.source ?? null,
    fromAt: query.from ?? null,
    toAt: query.to ?? null,
    search: query.search?.trim() || null,
    before: query.before ?? null,
    limit: query.limit + 1,
  })
}

export async function findAuditByOpId(db: ManagementDb, opId: string) {
  const row = await queries.getAuditByOpId.run(db, { opId })
  if (row === null) return undefined
  return {
    ...row,
    source: parseEnum(MANAGEMENT_SOURCES, row.source, 'audit source'),
    targetKind: parseEnum(AUDIT_TARGETS, row.targetKind, 'audit targetKind'),
  }
}
