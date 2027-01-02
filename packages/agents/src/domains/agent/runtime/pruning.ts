import { alarmAt, setAlarm, setAlarmNoLaterThan } from './alarms.ts'
import { needsPrune, pruneLimits, PRUNE_RETRY_MS } from '../../memory/prune/runs.ts'
import { pruneOnce } from '../../memory/prune/prune.ts'
import type { PruneDeps, PruneOutcome } from '../../memory/prune/deps.ts'
import type { LocalDb } from '../../object-storage/db.ts'

export const STORAGE_MAINTENANCE_ERROR =
  'storage_maintenance: the agent is archiving old history; retry later'

export async function pruneSlice(deps: PruneDeps, force: boolean): Promise<PruneOutcome> {
  const outcome = await pruneOnce(deps, { force })
  const remaining =
    !force && outcome === 'pruned' && (await needsPrune(deps.storage, await deps.local()))
  const retryAt =
    outcome === 'deferred' ? Date.now() + PRUNE_RETRY_MS : remaining ? Date.now() : undefined
  await setAlarm(deps.storage, 'prune', retryAt)
  return outcome
}

export async function schedulePruneIfNeeded(
  storage: DurableObjectStorage,
  local: LocalDb,
): Promise<void> {
  if (alarmAt(storage, 'prune') !== undefined) return
  if (await needsPrune(storage, local)) await setAlarm(storage, 'prune', Date.now())
}

export async function refuseWhenFull(storage: DurableObjectStorage): Promise<void> {
  const limits = await pruneLimits(storage)
  if (storage.sql.databaseSize <= limits.hardBytes) return
  await setAlarmNoLaterThan(storage, 'prune', Date.now())
  throw new Error(STORAGE_MAINTENANCE_ERROR)
}
