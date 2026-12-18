import { advanceExtractionProgress } from '../../agent/local-db/memory.repository.ts'
import { memoryDb, readableScopes } from '../store/db.ts'
import { pageMemories } from '../store/records.repository.ts'
import type { MemoryJobDeps } from './context.ts'
import { extractionReadThrough } from './operations.ts'

const COMPARISON_LIMIT = 10

export async function readExtractionEntries(deps: MemoryJobDeps, after?: number, limit?: number) {
  const running = await deps.runningJob()
  if (running?.job.kind !== 'extract') throw new Error('read_entries needs an extract job')
  const { job } = running
  const through = await extractionReadThrough(deps, running)
  if (after !== undefined && after > through) {
    throw new Error(`Start within the job's read range through ${through}`)
  }
  const start = Math.max(after ?? job.afterEntry, job.afterEntry)
  const source = deps.env.AGENTS.getByName(job.sourceAgentId)
  const page = await source.readEntries({
    after: start,
    limit: limit ?? 50,
    throughEntry: job.throughEntry,
  })
  using config = page.through > start ? await source.getConfig() : undefined
  const memories = config
    ? await pageMemories(
        memoryDb(deps.env.MEMORY_DB),
        job.sourceAgentId,
        readableScopes(job.sourceAgentId, config.sharedSpaces),
        start,
        page.through,
        COMPARISON_LIMIT + 1,
      )
    : []
  await advanceExtractionProgress(deps.storage, running.jobId, through, page.through)
  return {
    ...page,
    memories: memories.slice(0, COMPARISON_LIMIT),
    moreMemories: memories.length > COMPARISON_LIMIT,
  }
}
