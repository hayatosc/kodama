import type { LocalDb } from './local.ts'
import { queries } from './queries/index.ts'

export function continuationSources(db: LocalDb, now: number) {
  return new Set(
    queries.listContinuationSources.runSync(db.sql, { now }).flatMap(({ source }) => source ?? []),
  )
}
