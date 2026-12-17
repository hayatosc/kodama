import type { LocalDb } from './local.ts'
import { queries } from './queries/index.ts'

interface AlwaysLoadedCopy {
  id: number
  text: string
  revisionsJson: string
  skillsJson: string
  tasksJson: string
  checkedAt: number
}

interface AlwaysLoadedCopyInput {
  id?: number
  text: string
  revisionsJson: string
  skillsJson?: string
  tasksJson?: string
  checkedAt: number
}

export const EXTRACTION_READ_KEY = 'kodama:extraction-read'

export async function extractionProgress(storage: DurableObjectStorage, jobId: string) {
  const progress = await storage.get<{ jobId: string; through: number }>(EXTRACTION_READ_KEY)
  return progress?.jobId === jobId ? progress.through : undefined
}

export function advanceExtractionProgress(
  storage: DurableObjectStorage,
  jobId: string,
  fallback: number,
  through: number,
): Promise<void> {
  return storage.transaction(async (txn) => {
    const current = await txn.get<{ jobId: string; through: number }>(EXTRACTION_READ_KEY)
    await txn.put(EXTRACTION_READ_KEY, {
      jobId,
      through: Math.max(current?.jobId === jobId ? current.through : fallback, through),
    })
  })
}

export function rememberClaimEntry(local: LocalDb, taskId: string): number | undefined {
  return queries.getRememberClaim.runSync(local.sql, { taskId })?.entryId
}

export function claimRememberTurn(
  local: LocalDb,
  taskId: string,
  entryId: number,
  limit: number,
): number | undefined {
  return local.transactionSync(() => {
    const existing = rememberClaimEntry(local, taskId)
    if (existing !== undefined) return existing
    const turn = queries.getRememberTurn.runSync(local.sql, { entryId })
    if ((turn?.count ?? 0) >= limit) return undefined
    queries.insertRememberTurnUpsert.runSync(local.sql, { entryId, count: (turn?.count ?? 0) + 1 })
    queries.insertRememberClaim.runSync(local.sql, { taskId, entryId })
    return entryId
  })
}

export function storedMemoryCopy(local: LocalDb): AlwaysLoadedCopy | undefined {
  return queries.getAlwaysLoaded.runSync(local.sql) ?? undefined
}

export function saveMemoryCopy(local: LocalDb, row: AlwaysLoadedCopyInput): void {
  queries.insertAlwaysLoadedUpsert.runSync(local.sql, {
    id: row.id ?? 1,
    text: row.text,
    revisionsJson: row.revisionsJson,
    skillsJson: row.skillsJson ?? '[]',
    tasksJson: row.tasksJson ?? '[]',
    checkedAt: row.checkedAt,
  })
}

export function saveLocalTasks(local: LocalDb, tasksJson: string): void {
  queries.insertLocalTasksUpsert.runSync(local.sql, { tasksJson })
}

export function markMemoryChecked(local: LocalDb, now: number): void {
  queries.updateMarkMemoryChecked.runSync(local.sql, { checkedAt: now })
}
