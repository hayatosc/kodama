import type { Message } from '@earendil-works/pi-ai'
import type { LocalDb } from './local.ts'
import { queries } from './queries/index.ts'

export type BackgroundRetained = {
  head: number
  before: readonly Message[]
  after: readonly Message[]
}

export function backgroundRetained(
  db: LocalDb,
  conversationId: string,
): BackgroundRetained | undefined {
  const row = queries.getBackgroundRetained.runSync(db.sql, { conversationId })
  if (!row) return undefined
  const before: Message[] = JSON.parse(row.beforeJson)
  const after: Message[] = JSON.parse(row.afterJson)
  return { head: row.head, before, after }
}

export function saveBackgroundRetained(
  db: LocalDb,
  conversationId: string,
  retained: BackgroundRetained,
  now: number,
): void {
  queries.insertBackgroundRetainedUpsert.runSync(db.sql, {
    conversationId,
    head: retained.head,
    beforeJson: JSON.stringify(retained.before),
    afterJson: JSON.stringify(retained.after),
    updatedAt: now,
  })
}
