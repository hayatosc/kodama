import * as v from 'valibot'
import { parseEnum, prepareQuery } from '../../shared/reylo.ts'
import type { AuditPage, AuditQuery } from '../../protocol.ts'
import { AUDIT_TARGETS, MANAGEMENT_SOURCES } from './db.ts'
import type { ManagementDb } from './db.ts'
import { queries } from './queries/index.ts'

const DetailSchema = v.record(
  v.string(),
  v.union([v.string(), v.number(), v.boolean(), v.null(), v.array(v.string())]),
)

export async function readAudit(
  db: ManagementDb,
  query: AuditQuery & { limit: number },
): Promise<AuditPage> {
  const rows = await listAuditRows(db, query)
  const entries = rows.slice(0, query.limit).map(({ detailJson, ...row }) => {
    const detail = v.parse(DetailSchema, JSON.parse(detailJson))
    return {
      ...row,
      source: parseEnum(MANAGEMENT_SOURCES, row.source, 'audit source'),
      targetKind: parseEnum(AUDIT_TARGETS, row.targetKind, 'audit targetKind'),
      detail,
    }
  })
  return { entries, nextCursor: rows.length > query.limit ? (entries.at(-1)?.seq ?? null) : null }
}

export async function auditByOpId(db: ManagementDb, opId: string) {
  return findAuditByOpId(db, opId)
}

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
