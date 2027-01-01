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

interface ExtractionProgress {
  jobId: string
  through: number
  partial?: { entryId: number; offset: number }
}

export async function extractionProgress(storage: DurableObjectStorage, jobId: string) {
  const progress = await storage.get<ExtractionProgress>(EXTRACTION_READ_KEY)
  return progress?.jobId === jobId ? progress : undefined
}

export function advanceExtractionProgress(
  storage: DurableObjectStorage,
  next: ExtractionProgress,
): Promise<void> {
  return storage.transaction(async (txn) => {
    const current = await txn.get<ExtractionProgress>(EXTRACTION_READ_KEY)
    if (current?.jobId !== next.jobId) return txn.put(EXTRACTION_READ_KEY, next)
    const through = Math.max(current.through, next.through)
    let partial = current.partial
    if (
      next.partial &&
      (!partial ||
        next.partial.entryId > partial.entryId ||
        (next.partial.entryId === partial.entryId && next.partial.offset > partial.offset))
    )
      partial = next.partial
    await txn.put(EXTRACTION_READ_KEY, {
      jobId: next.jobId,
      through,
      ...(partial && partial.entryId > through && { partial }),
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
  consumeApproval?: () => void,
): number | undefined {
  return local.transactionSync(() => {
    const existing = rememberClaimEntry(local, taskId)
    if (existing !== undefined) return existing
    const turn = queries.getRememberTurn.runSync(local.sql, { entryId })
    if ((turn?.count ?? 0) >= limit) return undefined
    queries.insertRememberTurnUpsert.runSync(local.sql, { entryId, count: (turn?.count ?? 0) + 1 })
    queries.insertRememberClaim.runSync(local.sql, { taskId, entryId })
    consumeApproval?.()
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
