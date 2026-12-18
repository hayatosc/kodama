import { advanceExtractionProgress } from '../../agent/local-db/memory.repository.ts'
import { memoryDb } from '../store/db.ts'
import { pageMemories } from '../store/records.repository.ts'
import type { MemoryJobDeps } from './context.ts'
import { extractionReadThrough } from './operations.ts'

export async function readExtractionEntries(deps: MemoryJobDeps, after?: number, limit?: number) {
  const running = await deps.runningJob()
  if (running?.job.kind !== 'extract') throw new Error('read_entries needs an extract job')
  const { job } = running
  const through = await extractionReadThrough(deps, running)
  if (after !== undefined && after > through) {
    throw new Error(`Start within the job's read range through ${through}`)
  }
  const start = Math.max(after ?? job.afterEntry, job.afterEntry)
  const page = await deps.env.AGENTS.getByName(job.sourceAgentId).readEntries({
    after: start,
    limit: limit ?? 50,
    throughEntry: job.throughEntry,
  })
  const memories =
    page.through > start
      ? await pageMemories(memoryDb(deps.env.MEMORY_DB), job.sourceAgentId, start, page.through)
      : []
  await advanceExtractionProgress(deps.storage, running.jobId, through, page.through)
  return { ...page, memories }
}
