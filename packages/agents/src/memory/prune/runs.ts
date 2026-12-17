import * as v from 'valibot'
import type { LocalDb } from '../../agent/local-db/local.ts'
import {
  hasPrunableEntries,
  prunedThrough,
  unfinishedRun,
} from '../../agent/local-db/pruning.repository.ts'

export async function needsPrune(storage: DurableObjectStorage, local: LocalDb): Promise<boolean> {
  if (unfinishedRun(local) !== undefined) return true
  const limits = await pruneLimits(storage)
  if (storage.sql.databaseSize <= limits.thresholdBytes) return false
  return hasPrunableEntries(storage, prunedThrough(local))
}

const GIB = 1024 * 1024 * 1024
const MIB = 1024 * 1024

export interface PruneLimits {
  thresholdBytes: number
  hardBytes: number
  runBytes: number
}

export const DEFAULT_PRUNE_LIMITS: PruneLimits = {
  thresholdBytes: GIB,
  hardBytes: 8 * GIB,
  runBytes: 16 * MIB,
}

export const PRUNE_LIMITS_KEY = 'kodama:prune-limits'
const limitsSchema = v.partial(
  v.object({
    thresholdBytes: v.pipe(v.number(), v.minValue(0)),
    hardBytes: v.pipe(v.number(), v.minValue(0)),
    runBytes: v.pipe(v.number(), v.minValue(1)),
  }),
)

export const PRUNE_RETRY_MS = 10 * 60_000

export async function pruneLimits(storage: DurableObjectStorage): Promise<PruneLimits> {
  const parsed = v.safeParse(limitsSchema, await storage.get(PRUNE_LIMITS_KEY))
  const stored = parsed.success ? parsed.output : {}
  return {
    thresholdBytes: Math.min(
      DEFAULT_PRUNE_LIMITS.thresholdBytes,
      stored.thresholdBytes ?? Infinity,
    ),
    hardBytes: Math.min(DEFAULT_PRUNE_LIMITS.hardBytes, stored.hardBytes ?? Infinity),
    runBytes: Math.min(DEFAULT_PRUNE_LIMITS.runBytes, stored.runBytes ?? Infinity),
  }
}
