import type { LocalDb } from '../../object-storage/db.ts'

const DEFERRED_PRESET_SCHEDULES_KEY = 'kodama:deferred-preset-schedules'

export function readDeferredPresetSchedules(local: LocalDb): Set<string> {
  return new Set(local.kv.get<string[]>(DEFERRED_PRESET_SCHEDULES_KEY) ?? [])
}

export function writeDeferredPresetSchedules(local: LocalDb, ids: ReadonlySet<string>): void {
  if (ids.size === 0) local.kv.delete(DEFERRED_PRESET_SCHEDULES_KEY)
  else local.kv.put(DEFERRED_PRESET_SCHEDULES_KEY, [...ids])
}

export function clearDeferredPresetSchedule(local: LocalDb, taskId: string): void {
  const deferred = readDeferredPresetSchedules(local)
  if (deferred.delete(taskId)) writeDeferredPresetSchedules(local, deferred)
}
