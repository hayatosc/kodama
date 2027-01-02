import { setAlarmNoLaterThan } from '../runtime/alarms.ts'

export function armScheduling(storage: DurableObjectStorage): Promise<void> {
  return setAlarmNoLaterThan(storage, 'schedule', Date.now() + 60_000)
}
