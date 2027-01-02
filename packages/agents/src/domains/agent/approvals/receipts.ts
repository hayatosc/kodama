import { outboxReplay } from '../chat/outbox.ts'
import { contactReplay, contactView } from '../../object-storage/contacts.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import { cancellationReplay } from '../../object-storage/scheduled-tasks.ts'
import { scheduledCreationReplay } from '../scheduling/scheduling.ts'

export function mutationReceipt(db: LocalDb, tool: string, task: string, args: unknown) {
  if (tool === 'send_outbox') return outboxReplay(db, task)
  if (tool === 'cancel_scheduled_task') {
    return typeof args === 'object' &&
      args !== null &&
      'task_id' in args &&
      typeof args.task_id === 'string'
      ? cancellationReplay(db, task, args.task_id)
      : undefined
  }
  if (tool === 'schedule_task') return scheduledCreationReplay(db, task, args)
  if (typeof args !== 'object' || args === null || !('target' in args) || !('message' in args))
    return undefined
  const row = contactReplay(
    db,
    task,
    JSON.stringify({ target: args.target, message: args.message }),
  )
  return row && contactView(row, true)
}
