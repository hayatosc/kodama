import type { AgentSettings } from '../../protocol.ts'
import { auditStatement } from './audit.ts'
import { SETTINGS_SCHEMA_VERSION } from './config.ts'
import type { ManagementDb, VersionRow } from './db.ts'
import { advanceDesiredVersionStatement, reportAppliedVersion } from './registry-db.ts'
import { isReadOnlyMcpTool } from '../mcp/registration/definitions.ts'
import { prepareQuery } from '../../shared/reylo.ts'
import { parseVersionRow } from './db.ts'
import { queries } from './queries/index.ts'

interface VersionWrite {
  source: 'operator' | 'system'
  now: number
  opId: string
}

export function writeVersionStatements(
  db: ManagementDb,
  write: VersionWrite,
  agentId: string,
  expected: number,
  settings: AgentSettings,
  detail: { comment?: string; rollbackOf?: number },
): readonly [D1PreparedStatement, D1PreparedStatement, D1PreparedStatement] {
  const version = expected + 1
  return [
    insertConfigVersionStatement(db, {
      agentId,
      version,
      settingsJson: JSON.stringify(settings),
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      source: write.source,
      comment: detail.comment ?? null,
      createdAt: write.now,
    }),
    advanceDesiredVersionStatement(db, {
      version,
      updatedAt: write.now,
      agentId,
      expected,
    }),
    auditStatement(db, {
      opId: write.opId,
      at: write.now,
      source: write.source,
      action: detail.rollbackOf === undefined ? 'agent.config' : 'agent.config.rollback',
      targetKind: 'agent',
      targetId: agentId,
      detail: { version, ...detail },
    }),
  ] as const
}

export async function versionRow(
  db: ManagementDb,
  agentId: string,
  version: number,
): Promise<VersionRow | undefined> {
  return findConfigVersion(db, agentId, version)
}

export async function versionRows(
  db: ManagementDb,
  agentId: string,
  page: { before?: number; limit: number },
): Promise<VersionRow[]> {
  return listConfigVersionRows(db, agentId, page)
}

export async function reportApplied(
  db: ManagementDb,
  agentId: string,
  version: number,
): Promise<void> {
  await reportAppliedVersion(db, agentId, version)
}

export interface InsertConfigVersionParams {
  agentId: string
  version: number
  settingsJson: string
  schemaVersion: number
  source: 'operator' | 'system'
  comment: string | null
  createdAt: number
}

export function insertConfigVersionStatement(
  db: ManagementDb,
  params: InsertConfigVersionParams,
): D1PreparedStatement {
  return prepareQuery(db, queries.insertConfigVersion, params)
}

export async function findConfigVersion(
  db: ManagementDb,
  agentId: string,
  version: number,
): Promise<VersionRow | undefined> {
  const row = await queries.getConfigVersion.run(db, { agentId, version })
  return row === null ? undefined : parseVersionRow(row)
}

export async function listSettingsMigrationCandidates(
  db: ManagementDb,
  page: { cursor: string; limit: number; memoryAgentId: string; onlyAgent: string | null },
) {
  return queries.listSettingsMigrationCandidates.run(db, page)
}

export async function inheritedReadAsks(db: ManagementDb, agentId: string, version: number) {
  const rows = await queries.listInheritedReadAsks.run(db, { agentId, version })
  return new Set(
    rows
      .filter((row) => isReadOnlyMcpTool(row.endpoint, false, row.definitionJson))
      .map((row) => row.modelName),
  )
}

/** A tool that any earlier version enabled is missing because the operator removed it. */
export async function hadAnyTool(
  db: ManagementDb,
  agentId: string,
  tools: readonly string[],
): Promise<boolean> {
  const rows = await queries.listConfigToolsHistory.run(db, {
    agentId,
    toolsJson: JSON.stringify(tools),
  })
  return rows.length > 0
}

export async function listConfigVersionRows(
  db: ManagementDb,
  agentId: string,
  page: { before?: number; limit: number },
): Promise<VersionRow[]> {
  const rows = await queries.listConfigVersions.run(db, {
    agentId,
    before: page.before ?? null,
    limit: page.limit,
  })
  return rows.map(parseVersionRow)
}
