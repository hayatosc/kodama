import * as v from 'valibot'
import { toolPage } from '../lib/tool-output.ts'
import { MEMORY_AGENT_NAME } from '../memory/jobs.ts'
import { parseAgentRef } from '../validation.ts'
import { isUuid } from '../lib/uuid.ts'
import type { AgentStatus, AgentSummary } from '../protocol.ts'
import type { AgentRow, ManagementDb } from './db.ts'
import { ADMITTED_STATUSES } from './lifecycle-rules.ts'
import type { AgentUse } from './lifecycle-rules.ts'
import {
  findAgentById,
  findAgentByObjectName,
  listAgentsByPrefix,
  listDiscoverAgentRows,
  listRegistryAgents,
} from './registry.repository.ts'

export async function agentRow(db: ManagementDb, agentId: string): Promise<AgentRow> {
  const row = await findAgentById(db, agentId)
  if (row === undefined) throw new TypeError(`Unknown agent: ${agentId}`)
  return row
}

export async function isRemovedAgent(db: ManagementDb, agentId: string): Promise<boolean> {
  const row = await findAgentById(db, agentId)
  return row !== undefined && (row.status === 'deleting' || row.status === 'deleted')
}

export async function agentRowByObjectName(
  db: ManagementDb,
  objectName: string,
): Promise<AgentRow | undefined> {
  return findAgentByObjectName(db, objectName)
}

export function summaryOf(row: AgentRow): AgentSummary {
  return {
    agentId: row.agentId,
    kind: row.kind,
    displayName: row.displayName,
    ...(row.avatar === null ? {} : { avatar: row.avatar }),
    status: row.status,
    desiredVersion: row.currentVersion,
    appliedVersion: row.appliedVersion,
    pending: row.appliedVersion < row.currentVersion,
    ...(row.status === 'deleting' && row.purgeAfter !== null ? { purgeAfter: row.purgeAfter } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export async function admitAgent(
  db: ManagementDb,
  agentId: string,
  use: AgentUse,
): Promise<string> {
  const row = await findAgentById(db, agentId)
  if (row === undefined) throw new TypeError(`Unknown agent: ${agentId}`)
  if (row.kind !== 'working') throw new TypeError(`Unknown agent: ${agentId}`)
  if (!ADMITTED_STATUSES[use].includes(row.status)) {
    throw new Error(`agent_unavailable: ${agentId} is ${row.status}`)
  }
  return row.objectName
}

const MAX_CANDIDATES = 10

async function prefixMatches(db: ManagementDb, prefix: string): Promise<AgentRow[]> {
  return listAgentsByPrefix(db, `${prefix}%`, MAX_CANDIDATES + 1)
}

function ambiguous(ref: string, rows: readonly AgentRow[]): TypeError {
  const candidates = rows.slice(0, MAX_CANDIDATES).map((row) => row.agentId)
  return new TypeError(`Ambiguous agent prefix ${ref}; candidates: ${candidates.join(', ')}`)
}

export async function resolveAgentRef(db: ManagementDb, input: string): Promise<AgentRow> {
  const ref = parseAgentRef(input)
  if (isUuid(ref)) return agentRow(db, ref)
  const matches = await prefixMatches(db, ref)
  const [first, ...others] = matches
  if (first === undefined) throw new TypeError(`Unknown agent: ${ref}`)
  if (others.length > 0) throw ambiguous(ref, matches)
  return first
}

export async function discoverAgents(
  db: ManagementDb,
  filter: { query?: string; label?: string; cursor?: string },
) {
  const rows = await listDiscoverAgentRows(db, filter.cursor || null)
  const query = filter.query?.toLowerCase()
  const found = rows
    .slice(0, 50)
    .map((row) => {
      const metadata = v.parse(
        v.object({
          description: v.optional(v.string(), ''),
          labels: v.optional(v.array(v.string()), []),
        }),
        JSON.parse(row.settingsJson),
      )
      return { agentId: row.agentId, displayName: row.displayName, ...metadata }
    })
    .filter(
      (row) =>
        (!filter.label || row.labels.includes(filter.label)) &&
        (!query || `${row.displayName}\n${row.description}`.toLowerCase().includes(query)),
    )
  const agents = toolPage(found, { agents: [], nextCursor: found[0]?.agentId })
  const nextCursor =
    agents.length < found.length
      ? agents.at(-1)?.agentId
      : rows.length > 50
        ? rows[49]?.agentId
        : undefined
  const keeper = query && (await agentRowByObjectName(db, MEMORY_AGENT_NAME))
  const asked = keeper && keeper.displayName.toLowerCase().includes(query)
  return {
    agents,
    nextCursor,
    ...(asked && {
      note: `${JSON.stringify(keeper.displayName)} exists: it collects the shared memory of this workspace in the background. It cannot be contacted. Tell the user so, and use the memory tools for what it has stored.`,
    }),
  }
}

export async function listAgentRows(
  db: ManagementDb,
  filter: { kind?: AgentRow['kind']; status?: AgentStatus },
): Promise<AgentRow[]> {
  return listRegistryAgents(db, filter)
}
