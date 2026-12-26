import type { AgentEnv } from '../../env.ts'
import type { WorkspaceHistoryState, WorkspaceState } from '../../agent/workspace/types.ts'
import type { WorkspaceAgentMap } from '../../agent/workspace/views.ts'
import { workspaceViewOf } from '../../agent/workspace/views.ts'
import { memoryDb } from '../../memory/store/db.ts'
import { listWorkspaceRoomRecords } from '../../memory/workspace-discovery.repository.ts'
import { workspaceMemoryViewOf } from '../../memory/operator.repository.ts'
import type {
  WorkspaceDiscoveryItem,
  WorkspaceDiscoveryPage,
  WorkspaceDiscoveryQuery,
  WorkspaceFreshness,
  WorkspaceOverview,
  WorkspaceOverviewDecision,
  WorkspaceOverviewTopic,
  WorkspaceStatusView,
  WorkspaceStatus,
  WorkspaceWorkSummary,
} from '../../protocol.ts'
import { findWorkspaceById } from '../workspace.repository.ts'
import {
  listWorkspaceDirectoryPage,
  projectWorkspaceDirectory,
  type WorkspaceDirectoryRow,
} from '../workspace.repository.ts'
import { listRegistryAgentsByIds } from '../registry.repository.ts'
import type { ManagementDb } from '../db.ts'
import { workspaceWorkSummaries } from './work-progress.ts'
import { LARGE_TOOL_OUTPUT_BYTES } from '../../lib/tool-output.ts'

export interface WorkspaceDiscoveryEnv {
  AGENTS: AgentEnv['AGENTS']
  MEMORY_DB: AgentEnv['MEMORY_DB']
}

const MAX_EXCERPT = 240
const MAX_GOAL = 1_000

function workspaceStatusOf(row: WorkspaceDirectoryRow): WorkspaceStatus {
  if (row.status === 'creating')
    throw new TypeError(`workspace_not_initialized: ${row.workspaceId}`)
  return row.status
}

function workspaceLink(workspaceId: string): string {
  return `/workspaces/${workspaceId}`
}

function encodeCursor(updatedAt: number, workspaceId: string): string {
  return btoa(JSON.stringify([updatedAt, workspaceId]))
}

function decodeCursor(cursor: string): { updatedAt: number; workspaceId: string } {
  try {
    const parsed: unknown = JSON.parse(atob(cursor))
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 2 ||
      typeof parsed[0] !== 'number' ||
      typeof parsed[1] !== 'string'
    ) {
      throw new Error('invalid')
    }
    return { updatedAt: parsed[0], workspaceId: parsed[1] }
  } catch {
    throw new TypeError('Invalid workspace cursor')
  }
}

async function agentDirectory(
  db: ManagementDb,
  memberIds: readonly string[],
): Promise<WorkspaceAgentMap> {
  const rows = await listRegistryAgentsByIds(db, memberIds)
  return new Map(rows.map((row) => [row.agentId, row]))
}

async function roomDecisions(
  env: WorkspaceDiscoveryEnv,
  workspaceId: string,
  memberIds: readonly string[],
  workspaceStatus: string,
): Promise<WorkspaceOverviewDecision[]> {
  const records = await listWorkspaceRoomRecords(memoryDb(env.MEMORY_DB), workspaceId, 5)
  return records.map((record) => {
    const view = workspaceMemoryViewOf(record, memberIds, workspaceStatus)
    return {
      memoryId: view.memoryId,
      kind: view.kind,
      content: excerpt(view.content),
      observedAt: view.observedAt,
      createdAt: view.createdAt,
      sourceAvailable: view.source.available,
    }
  })
}

function rowFreshness(
  row: WorkspaceDirectoryRow,
  state: {
    revision: number
    name: string
    instructions: string
    status: WorkspaceDirectoryRow['status']
    memberIds: readonly string[]
    updatedAt: number
  },
): WorkspaceFreshness {
  if (
    row.projectionRevision === state.revision &&
    row.name === state.name &&
    row.instructions === state.instructions &&
    row.status === state.status &&
    row.updatedAt === state.updatedAt &&
    row.memberIds.length === state.memberIds.length &&
    row.memberIds.every((id, index) => id === state.memberIds[index])
  ) {
    return 'fresh'
  }
  return 'stale'
}

function matchesQuery(name: string, instructions: string, query: string): boolean {
  const needle = query.toLowerCase()
  return name.toLowerCase().includes(needle) || instructions.toLowerCase().includes(needle)
}

function matchesFilters(state: WorkspaceState, query: WorkspaceDiscoveryQuery): boolean {
  if (query.status !== undefined && state.status !== query.status) return false
  if (
    query.waiting === true &&
    (state.status !== 'active' ||
      (state.activeTurnCount === 0 && state.lastMessageSeq <= state.readPosition))
  )
    return false
  return query.query === undefined || matchesQuery(state.name, state.instructions, query.query)
}

// SQLite only folds ASCII case. Narrow by the longest run it can compare, then
// let matchesQuery check the full text; undefined leaves every row to that check.
function directoryNeedle(query: string): string | undefined {
  let longest = ''
  let run = ''
  for (const char of query) {
    const foldedOutsideAscii = char.toLowerCase() !== char.toUpperCase() && !/^[a-z]$/i.test(char)
    run = foldedOutsideAscii ? '' : run + char
    if (run.length > longest.length) longest = run
  }
  return longest === '' ? undefined : longest
}

function excerpt(text: string): string {
  return text.length > MAX_EXCERPT ? `${text.slice(0, MAX_EXCERPT)}…` : text
}

export async function discoverWorkspaces(
  env: WorkspaceDiscoveryEnv,
  db: ManagementDb,
  query: WorkspaceDiscoveryQuery,
): Promise<WorkspaceDiscoveryPage> {
  const limit = query.limit ?? 10
  const cursor = query.cursor === undefined ? undefined : decodeCursor(query.cursor)
  const needle = query.query === undefined ? undefined : directoryNeedle(query.query)
  const rows = await listWorkspaceDirectoryPage(
    db,
    {
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(needle === undefined ? {} : { query: needle }),
      ...(query.waiting === undefined ? {} : { waiting: query.waiting }),
    },
    cursor,
    limit + 1,
  )
  const pageRows = rows.slice(0, limit)
  const states: (WorkspaceState | undefined)[] = []
  let nextStateIndex = 0
  const stateWorker = async () => {
    while (nextStateIndex < pageRows.length) {
      const index = nextStateIndex++
      const row = pageRows[index]
      if (row === undefined) continue
      try {
        states[index] = await env.AGENTS.getByName(row.objectName).workspaceDiscoveryState()
      } catch {
        states[index] = undefined
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, pageRows.length) }, () => stateWorker()))
  const memberIds = [
    ...new Set(
      pageRows.flatMap((row, index) => {
        const state = states[index]
        return state === undefined ? row.memberIds : [...row.memberIds, ...state.memberIds]
      }),
    ),
  ]
  const agents = await agentDirectory(db, memberIds)
  const workspaces = await Promise.all(
    pageRows.map(
      async (
        row,
        index,
      ): Promise<
        | {
            item: WorkspaceDiscoveryItem
            repair?: WorkspaceState
          }
        | undefined
      > => {
        const state = states[index]
        if (state === undefined) {
          if (query.query !== undefined && !matchesQuery(row.name, row.instructions, query.query))
            return undefined
          return {
            item: {
              workspaceId: row.workspaceId,
              name: row.name,
              status: workspaceStatusOf(row),
              goals: row.instructions.slice(0, MAX_GOAL),
              members: workspaceMemberFallback(row, agents),
              createdAt: row.createdAt,
              updatedAt: row.updatedAt,
              working: row.activeTurnCount > 0,
              lastMessageSeq: row.lastMessageSeq,
              link: workspaceLink(row.workspaceId),
              freshness: 'unavailable',
            },
          }
        }
        const repair = rowFreshness(row, state) === 'stale' ? state : undefined
        if (!matchesFilters(state, query)) {
          if (repair !== undefined)
            await projectWorkspaceDirectory(db, repair).catch(() => undefined)
          return undefined
        }
        const view = workspaceViewOf(state, agents)
        return {
          item: {
            workspaceId: view.workspaceId,
            name: view.name,
            status: view.status,
            goals: view.instructions.slice(0, MAX_GOAL),
            members: view.members,
            createdAt: view.createdAt,
            updatedAt: view.updatedAt,
            working: view.working,
            lastMessageSeq: view.lastMessageSeq,
            link: workspaceLink(view.workspaceId),
            freshness: 'fresh',
          },
          ...(repair === undefined ? {} : { repair }),
        }
      },
    ),
  )
  const hasMoreRows = rows.length > limit
  const included: WorkspaceDiscoveryItem[] = []
  let lastIncludedRow: WorkspaceDirectoryRow | undefined
  let stoppedEarly = false
  for (let index = 0; index < pageRows.length; index++) {
    const row = pageRows[index]
    const entry = workspaces[index]
    if (row === undefined) continue
    if (entry === undefined) continue
    const hasFollowingRows = index < pageRows.length - 1 || hasMoreRows
    const candidate = {
      workspaces: [...included, entry.item],
      ...(hasFollowingRows ? { nextCursor: encodeCursor(row.updatedAt, row.workspaceId) } : {}),
    }
    if (
      included.length > 0 &&
      new TextEncoder().encode(JSON.stringify(candidate)).byteLength > LARGE_TOOL_OUTPUT_BYTES
    ) {
      stoppedEarly = true
      break
    }
    if (entry.repair !== undefined) {
      await projectWorkspaceDirectory(db, entry.repair).catch(() => undefined)
    }
    included.push(entry.item)
    lastIncludedRow = row
  }
  if (included.length === 0) {
    if (pageRows.length > 0 && hasMoreRows) {
      const last = pageRows[pageRows.length - 1]
      if (last !== undefined) {
        return {
          workspaces: [],
          nextCursor: encodeCursor(last.updatedAt, last.workspaceId),
        }
      }
    }
    return { workspaces: [] }
  }
  const moreAfterLast = stoppedEarly || hasMoreRows
  return {
    workspaces: included,
    ...(moreAfterLast && lastIncludedRow !== undefined
      ? { nextCursor: encodeCursor(lastIncludedRow.updatedAt, lastIncludedRow.workspaceId) }
      : {}),
  }
}

function workspaceMemberFallback(
  row: WorkspaceDirectoryRow,
  agents: WorkspaceAgentMap,
): WorkspaceDiscoveryItem['members'] {
  return row.memberIds.map((agentId) => {
    const participation = row.participations[agentId] ?? 'normal'
    const agent = agents.get(agentId)
    if (agent === undefined) {
      return {
        agentId,
        displayName: '削除済みエージェント',
        status: 'deleted' as const,
        participation,
      }
    }
    return {
      agentId,
      displayName: agent.displayName,
      ...(agent.avatar === null ? {} : { avatar: agent.avatar }),
      status: agent.status,
      participation,
    }
  })
}

async function safeWorks(
  stub: {
    workspaceWorks(): Promise<
      {
        workId: string
        workspaceId: string
        assigneeAgentId: string
        title: string
        status: string
        revision: number
        updatedAt: number
      }[]
    >
  },
  db: ManagementDb,
  workspaceId: string,
): Promise<WorkspaceWorkSummary[]> {
  return workspaceWorkSummaries(db, await stub.workspaceWorks(), workspaceId, 100)
}

export async function workspaceOverview(
  env: WorkspaceDiscoveryEnv,
  db: ManagementDb,
  workspaceId: string,
): Promise<WorkspaceOverview> {
  const row = await findWorkspaceById(db, workspaceId)
  if (row === undefined) throw new TypeError(`Unknown workspace: ${workspaceId}`)
  const stub = env.AGENTS.getByName(row.objectName)
  let state: Awaited<ReturnType<typeof stub.workspaceState>>
  try {
    state = await stub.workspaceState()
  } catch {
    return {
      available: false,
      workspaceId,
      name: row.name,
      status: workspaceStatusOf(row),
      link: workspaceLink(workspaceId),
      freshness: 'unavailable',
    }
  }
  if (rowFreshness(row, state) === 'stale') await projectWorkspaceDirectory(db, state)
  const agents = await agentDirectory(db, state.memberIds)
  const view = workspaceViewOf(state, agents)
  let topics: WorkspaceOverviewTopic[] = []
  let historyOk = true
  try {
    const history: WorkspaceHistoryState = await stub.workspaceHistory({ limit: 20 })
    topics = history.messages.slice(-5).map((message) => ({
      seq: message.seq,
      content: excerpt(message.content),
      createdAt: message.createdAt,
    }))
  } catch {
    topics = []
    historyOk = false
  }
  let decisions: WorkspaceOverviewDecision[] = []
  let decisionsOk = true
  try {
    decisions = await roomDecisions(env, workspaceId, state.memberIds, state.status)
  } catch {
    decisions = []
    decisionsOk = false
  }
  let works: WorkspaceWorkSummary[] = []
  try {
    works = await safeWorks(stub, db, workspaceId)
  } catch {
    works = []
  }
  return {
    available: true,
    workspaceId: view.workspaceId,
    name: view.name,
    status: view.status,
    goals: view.instructions.slice(0, MAX_GOAL),
    members: view.members,
    createdAt: view.createdAt,
    updatedAt: view.updatedAt,
    working: view.working,
    lastMessageSeq: view.lastMessageSeq,
    link: workspaceLink(view.workspaceId),
    recentTopics: topics,
    decisions,
    works,
    freshness: historyOk && decisionsOk ? rowFreshness(row, state) : 'stale',
  }
}

export async function workspaceStatus(
  env: WorkspaceDiscoveryEnv,
  db: ManagementDb,
  workspaceId: string,
): Promise<WorkspaceStatusView> {
  const row = await findWorkspaceById(db, workspaceId)
  if (row === undefined) throw new TypeError(`Unknown workspace: ${workspaceId}`)
  const stub = env.AGENTS.getByName(row.objectName)
  try {
    const state = await stub.workspaceState()
    if (rowFreshness(row, state) === 'stale') await projectWorkspaceDirectory(db, state)
    return {
      available: true,
      workspaceId,
      name: state.name,
      status: state.status,
      working: state.activeTurnCount > 0,
      activeTurnCount: state.activeTurnCount,
      lastMessageSeq: state.lastMessageSeq,
      createdAt: state.createdAt,
      updatedAt: state.updatedAt,
      link: workspaceLink(workspaceId),
      works: await safeWorks(stub, db, workspaceId),
      freshness: rowFreshness(row, state),
    }
  } catch {
    return {
      available: false,
      workspaceId,
      name: row.name,
      status: workspaceStatusOf(row),
      working: row.activeTurnCount > 0,
      activeTurnCount: row.activeTurnCount,
      lastMessageSeq: row.lastMessageSeq,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      link: workspaceLink(workspaceId),
      freshness: 'unavailable',
    }
  }
}
