import { safeFailure } from '../lib/errors.ts'
import type { Harness } from '@earendil-works/pi-durable'
import { setAlarm, setAlarmNoLaterThan } from './runtime/alarms.ts'
import { appliedSettings, CONFIG_VERSION_KEY } from './runtime/config-apply.ts'
import { isIdle } from './runtime/harness.ts'
import { extractionCheckpoint } from '../memory/store/checkpoint.repository.ts'
import { memoryDb } from '../memory/store/db.ts'
import {
  refreshAlwaysLoaded,
  refreshAlwaysLoadedIfChanged,
} from '../memory/working/always-loaded.service.ts'
import { extractionJobs, MEMORY_AGENT_NAME } from '../memory/jobs.ts'
import type { WorkingMemoryDeps } from '../memory/working/deps.ts'
import { latestEntryId } from '../memory/transcript.ts'

export const EXTRACT_IDLE_DELAY_MS = 10 * 60_000

const EXTRACT_PENDING_KEY = 'kodama:extract-pending'

export async function extracts(storage: DurableObjectStorage): Promise<boolean> {
  return (await appliedSettings(storage))?.memoryPolicy.extract !== false
}

export function createMemoryRefresh(storage: DurableObjectStorage) {
  let next = 0
  let published = 0
  return async (memory: WorkingMemoryDeps, options: { onlyIfChanged?: boolean } = {}) => {
    try {
      const generation = ++next
      const version = storage.kv.get<number>(CONFIG_VERSION_KEY)
      const isCurrent = () => {
        if (storage.kv.get<number>(CONFIG_VERSION_KEY) !== version || generation < published)
          return false
        published = generation
        return true
      }
      if (options.onlyIfChanged === true) await refreshAlwaysLoadedIfChanged(memory, isCurrent)
      else await refreshAlwaysLoaded(memory, isCurrent)
    } catch (error) {
      console.error('Long-term memory refresh failed', safeFailure(error))
    }
  }
}

export async function markActivity(storage: DurableObjectStorage): Promise<void> {
  await storage.put(EXTRACT_PENDING_KEY, true)
  await setAlarm(storage, 'extract', undefined)
}

export async function scheduleExtraction(
  storage: DurableObjectStorage,
  idleDelayMs: number = EXTRACT_IDLE_DELAY_MS,
): Promise<void> {
  if (!(await extracts(storage))) return
  if (await storage.get<boolean>(EXTRACT_PENDING_KEY)) {
    await setAlarmNoLaterThan(storage, 'extract', Date.now() + idleDelayMs)
  }
}

export async function runExtraction(
  memory: WorkingMemoryDeps,
  harness: Harness,
  storage: DurableObjectStorage,
  restricted: () => boolean,
): Promise<void> {
  if (!(await extracts(storage))) {
    await setAlarm(storage, 'extract', undefined)
    return
  }
  if (!(await isIdle(harness))) return
  if (await extractNewEntries(memory, harness, restricted))
    await storage.delete(EXTRACT_PENDING_KEY)
  await setAlarm(storage, 'extract', undefined)
}

async function extractNewEntries(
  memory: WorkingMemoryDeps,
  harness: Harness,
  restricted: () => boolean,
): Promise<boolean> {
  const agentId = memory.agentId()
  const latest = await latestEntryId(harness)
  const checkpoint = await extractionCheckpoint(memoryDb(memory.env.MEMORY_DB), agentId)
  if (latest === undefined) return true
  const queue = memory.env.AGENTS.getByName(MEMORY_AGENT_NAME)
  for (const job of extractionJobs(agentId, checkpoint, latest)) {
    if (restricted()) return false
    await queue.enqueue(job)
  }
  return true
}
