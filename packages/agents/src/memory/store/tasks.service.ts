import {
  changedTaskBody,
  checkedTaskProgress,
  TASK_ARCHIVE_DAYS,
  TASK_LIST_LIMIT,
} from '../tasks.ts'
import type { TaskBodyChange, TaskProgressWrite, VisibleTask } from '../tasks.ts'
import { agentScope } from './db.ts'
import type { MemoryDb } from './db.ts'
import { applyPlan } from './records.service.ts'
import {
  bumpScope,
  claimRevision,
  conflict,
  insertOp,
  recordLedger,
  taskWriteConflict,
} from './statements.repository.ts'
import type {
  OperationContext,
  OperationResult,
  Plan,
  Statements,
} from './statements.repository.ts'
import {
  archiveTaskProgressStatement,
  insertTaskProgressStatement,
  listCompletedTasksBefore,
  listTaskProgress,
  listVisibleTaskRows,
  readTaskProgress,
  updateTaskProgressStatement,
} from './tasks.repository.ts'
import type { TaskProgress } from './tasks.repository.ts'

export { listTaskProgress, readTaskProgress }
export type { TaskProgress }

const CURATE_BATCH = 200
const DAY_MS = 24 * 60 * 60 * 1000

function taskKey(agentId: string, slug: string): string {
  return `${agentId}/${slug}`
}

export async function visibleTasks(db: MemoryDb, agentId: string): Promise<VisibleTask[]> {
  const rows = await listVisibleTaskRows(db, agentId, { limit: TASK_LIST_LIMIT })
  const tasks: VisibleTask[] = []
  for (const row of rows) {
    if (row.status === 'in_progress' || row.status === 'blocked') {
      tasks.push({ slug: row.slug, title: row.title, status: row.status, summary: row.summary })
    }
  }
  return tasks.sort((a, b) => a.slug.localeCompare(b.slug))
}

export async function writeTaskProgress(
  db: MemoryDb,
  context: OperationContext,
  { body, add, replace, ...input }: Omit<TaskProgressWrite, 'body'> & TaskBodyChange,
): Promise<OperationResult & { replayed: boolean }> {
  const key = taskKey(input.agentId, input.slug)
  return applyPlan(db, context, async (): Promise<Plan> => {
    const current = await readTaskProgress(db, input.agentId, input.slug)
    const write = checkedTaskProgress({
      ...input,
      body: changedTaskBody(current?.body, { body, add, replace }),
    })
    if (write.revision !== undefined && (current?.revision ?? undefined) !== write.revision) {
      return taskWriteConflict(
        db,
        context,
        key,
        current === undefined ? 'no_task' : 'target_changed',
      )
    }
    const nextRevision = (current?.revision ?? 0) + 1
    const result: OperationResult = { status: 'applied', recordId: key }
    const change =
      current === undefined
        ? insertTaskProgressStatement(db, {
            agentId: write.agentId,
            slug: write.slug,
            title: write.title,
            status: write.status,
            summary: write.summary,
            body: write.body,
            createdAt: context.now,
            updatedAt: context.now,
          })
        : updateTaskProgressStatement(db, {
            agentId: write.agentId,
            slug: write.slug,
            title: write.title,
            status: write.status,
            summary: write.summary,
            body: write.body,
            updatedAt: context.now,
            nextRevision,
            revision: current.revision,
          })
    const statements: Statements = [
      insertOp(db, context, 'task_write', result),
      change,
      claimRevision(db, context, 'task', key, nextRevision),
      recordLedger(
        db,
        context,
        'task_write',
        key,
        { status: write.status, title: write.title },
        'task',
      ),
      bumpScope(db, context, agentScope(write.agentId)),
    ]
    return { result, statements, claim: { target: 'task', id: key, operation: 'task_write' } }
  })
}

export async function curateTasks(db: MemoryDb, runId: string, now: number): Promise<number> {
  const before = now - TASK_ARCHIVE_DAYS * DAY_MS
  const rows = await listCompletedTasksBefore(db, before, CURATE_BATCH)
  let archived = 0
  for (const row of rows) {
    const key = taskKey(row.agentId, row.slug)
    const context: OperationContext = {
      opId: `curate-task:${key}@${row.revision}`,
      jobId: runId,
      runId,
      actor: 'consolidation',
      now,
    }
    const outcome = await applyPlan(db, context, async (): Promise<Plan> => {
      const current = await readTaskProgress(db, row.agentId, row.slug)
      if (current === undefined || current.revision !== row.revision) {
        return conflict(db, context, key, 'target_changed', 'task')
      }
      const nextRevision = current.revision + 1
      const result: OperationResult = { status: 'applied', recordId: key }
      const statements: Statements = [
        insertOp(db, context, 'task_archived', result),
        archiveTaskProgressStatement(db, {
          agentId: row.agentId,
          slug: row.slug,
          nextRevision,
          revision: row.revision,
          updatedAt: now,
        }),
        claimRevision(db, context, 'task', key, nextRevision),
        recordLedger(db, context, 'task_archived', key, {}, 'task'),
        bumpScope(db, context, agentScope(row.agentId)),
      ]
      return { result, statements, claim: { target: 'task', id: key, operation: 'task_archived' } }
    })
    if (outcome.status === 'applied' && !outcome.replayed) archived++
  }
  return archived
}
