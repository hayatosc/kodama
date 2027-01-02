import { defineExtension, section } from '@earendil-works/pi-durable'
import type { Extension } from '@earendil-works/pi-durable'
import { recentOutboxSummaries } from '../chat/notifications.ts'
import type { LocalDb } from '../../object-storage/db.ts'

function outboxText(
  items: readonly { seq: number; summary: string; createdAt: number }[],
): string | undefined {
  if (items.length === 0) return undefined
  return [
    'Recent alerts already sent to the operator (avoid repeating identical alerts):',
    ...items.map((item) => `- (${new Date(item.createdAt).toISOString()}) ${item.summary}`),
  ].join('\n')
}

export function createOutboxExtension(local: () => Promise<LocalDb>): Extension {
  return defineExtension({
    name: 'kodama-outbox',
    sections: [
      section('recent-outbox', async () => outboxText(recentOutboxSummaries(await local(), 5))),
    ],
  })
}
