import type { Harness } from '@earendil-works/pi-durable'
import type { AgentEnv } from '../../env.ts'
import type { LocalDb } from '../../agent/local-db/local.ts'
import { safeToDelete } from './delete.ts'
import { pruneLimits } from './runs.ts'
import { deleteRows, unfinishedRun } from '../../agent/local-db/pruning.repository.ts'
import { catalog, exportRun, prepare } from './steps.ts'

export type PruneOutcome = 'nothing' | 'deferred' | 'pruned'

export interface PruneDeps {
  storage: DurableObjectStorage
  env: Pick<AgentEnv, 'MEMORY_DB' | 'ARCHIVE' | 'AGENTS'>
  agentId: () => string
  local: () => Promise<LocalDb>
  harness: () => Promise<Harness>
  exclusive: (check: (harness: Harness) => Promise<boolean>, mutate: () => void) => Promise<boolean>
  archive: boolean
  extracts: () => Promise<boolean>
  enqueueIfExtracting: (job: unknown) => Promise<unknown>
  afterState?: (state: string) => Promise<void>
  now?: () => number
}

export async function pruneOnce(
  deps: PruneDeps,
  options: { force?: boolean } = {},
): Promise<PruneOutcome> {
  const local = await deps.local()
  const limits = await pruneLimits(deps.storage)
  let run = unfinishedRun(local)
  if (run === undefined) {
    if (!options.force && deps.storage.sql.databaseSize <= limits.thresholdBytes) return 'nothing'
    run = await prepare(deps, local, limits)
    if (run === undefined) return 'nothing'
    await deps.afterState?.(run.state)
  }
  const now = () => deps.now?.() ?? Date.now()
  if (run.state === 'prepared') {
    run = await exportRun(deps, local, run, now())
    await deps.afterState?.(run.state)
  }
  if (run.state === 'exported') {
    run = await catalog(deps, local, run, now())
    await deps.afterState?.(run.state)
  }
  const current = run
  const deleted = await deps.exclusive(
    (harness) => safeToDelete(deps.storage, harness, current),
    () => deleteRows(deps.storage, local, current, now()),
  )
  if (!deleted) return 'deferred'
  await deps.afterState?.('deleted')
  return 'pruned'
}
