import type { LocalDb } from '../../object-storage/db.ts'
import { listReservations } from '../../object-storage/scheduled-tasks.ts'
import type { ScheduleCall } from '../../capabilities/scheduled-tasks.ts'
import { toolPage } from '../../../shared/tool-output.ts'

export function readSchedules(local: LocalDb, call: Extract<ScheduleCall, { operation: 'list' }>) {
  const page = listReservations(local, call.filter, call.cursor)
  const tasks = toolPage(page.tasks, { tasks: [], nextCursor: page.tasks[0]?.taskId })
  const nextCursor = tasks.length < page.tasks.length ? tasks.at(-1)?.taskId : page.nextCursor
  return { tasks, nextCursor }
}
