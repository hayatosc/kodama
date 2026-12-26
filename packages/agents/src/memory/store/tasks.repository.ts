import { parseEnum, prepareQuery } from '../../lib/reylo.ts'
import { TASK_PROGRESS_STATUSES } from '../tasks.ts'
import type { TaskProgressStatus } from '../tasks.ts'
import type { MemoryDb } from './db.ts'
import { queries } from './queries/index.ts'

export interface TaskProgress {
  agentId: string
  slug: string
  title: string
  status: TaskProgressStatus
  summary: string
  body: string
  revision: number
  createdAt: number
  updatedAt: number
}

function parseTaskProgress<T extends { status: string }>(row: T) {
  return {
    ...row,
    status: parseEnum(TASK_PROGRESS_STATUSES, row.status, 'task progress status'),
  }
}

export async function readTaskProgress(
  db: MemoryDb,
  agentId: string,
  slug: string,
): Promise<TaskProgress | undefined> {
  const row = await queries.getTaskProgress.run(db, { agentId, slug })
  return row === null ? undefined : parseTaskProgress(row)
}

export async function listTaskProgress(
  db: MemoryDb,
  agentId: string,
  options: {
    includeArchived?: boolean
    limit?: number
    before?: { updatedAt: number; slug: string }
  } = {},
) {
  const rows = await queries.listTaskProgress.run(db, {
    agentId,
    before: options.before?.updatedAt ?? null,
    cursor: options.before?.slug ?? '',
    includeArchived: options.includeArchived ? 1 : 0,
    limit: options.limit ?? 50,
  })
  return rows.map(parseTaskProgress)
}

export async function listVisibleTaskRows(
  db: MemoryDb,
  agentId: string,
  { limit, includeCompleted = false }: { limit: number; includeCompleted?: boolean },
) {
  const rows = await queries.listVisibleTasks.run(db, {
    agentId,
    limit,
    includeCompleted: includeCompleted ? 1 : 0,
  })
  return rows.map((row) => ({
    ...row,
    status: parseEnum(['in_progress', 'blocked', 'completed'], row.status, 'visible task status'),
  }))
}

export function insertTaskProgressStatement(
  db: MemoryDb,
  params: {
    agentId: string
    slug: string
    title: string
    status: TaskProgressStatus
    summary: string
    body: string
    createdAt: number
    updatedAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertTaskProgress, params)
}

export function updateTaskProgressStatement(
  db: MemoryDb,
  params: {
    agentId: string
    slug: string
    title: string
    status: TaskProgressStatus
    summary: string
    body: string
    updatedAt: number
    nextRevision: number
    revision: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateTaskProgress, params)
}

export function archiveTaskProgressStatement(
  db: MemoryDb,
  params: {
    agentId: string
    slug: string
    nextRevision: number
    revision: number
    updatedAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateArchiveTaskProgress, params)
}

export async function listCompletedTasksBefore(
  db: MemoryDb,
  before: number,
  limit: number,
): Promise<TaskProgress[]> {
  return (await queries.listCompletedTasksBefore.run(db, { before, limit })).map(parseTaskProgress)
}
