import type { Message } from '@earendil-works/pi-ai'
import * as v from 'valibot'
import { AttachmentRef } from '../../../protocol/attachments.ts'
import type { LocalDb } from './db.ts'
import { queries } from './queries/index.ts'

export type BackgroundRetained = {
  head: number
  summary: string
  attachments: readonly AttachmentRef[]
  before: readonly Message[]
  after: readonly Message[]
}

function isMessage(value: unknown): value is Message {
  return (
    typeof value === 'object' &&
    value !== null &&
    'role' in value &&
    (value.role === 'user' || value.role === 'assistant' || value.role === 'toolResult') &&
    'content' in value
  )
}

function parseMessages(raw: string): Message[] {
  const parsed: unknown = JSON.parse(raw)
  if (!Array.isArray(parsed) || !parsed.every(isMessage))
    throw new Error('Invalid retained background messages')
  return parsed
}

export function backgroundRetained(
  db: LocalDb,
  conversationId: string,
  head: number,
): BackgroundRetained | undefined {
  const row = queries.getBackgroundRetained.runSync(db.sql, { conversationId, head })
  if (!row) return undefined
  const before = parseMessages(row.beforeJson)
  const after = parseMessages(row.afterJson)
  const attachments = v.parse(v.array(AttachmentRef), JSON.parse(row.attachmentsJson))
  return { head: row.head, summary: row.summary, attachments, before, after }
}

export function backgroundScopeForSource(
  db: LocalDb,
  conversationId: string,
  source: number,
): string | undefined {
  for (const row of queries.listBackgroundRetained.runSync(db.sql, { conversationId })) {
    for (const message of [...parseMessages(row.beforeJson), ...parseMessages(row.afterJson)]) {
      if (message.role !== 'user' || typeof message.content === 'string') continue
      for (const block of message.content) {
        if (
          'kodamaSource' in block &&
          block.kodamaSource === source &&
          'kodamaScope' in block &&
          typeof block.kodamaScope === 'string'
        )
          return block.kodamaScope
      }
    }
  }
  return undefined
}

export function deleteBackgroundRetainedBefore(
  db: LocalDb,
  conversationId: string,
  head: number,
): void {
  queries.deleteBackgroundRetainedBefore.runSync(db.sql, { conversationId, head })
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
    summary: retained.summary,
    attachmentsJson: JSON.stringify(retained.attachments),
    beforeJson: JSON.stringify(retained.before),
    afterJson: JSON.stringify(retained.after),
    updatedAt: now,
  })
}
