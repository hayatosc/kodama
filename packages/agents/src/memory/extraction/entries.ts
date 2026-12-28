import {
  advanceExtractionProgress,
  extractionProgress,
} from '../../agent/local-db/memory.repository.ts'
import { toolLines } from '../../lib/tool-output.ts'
import type { EntryText } from '../transcript.ts'
import { memoryDb, readableScopes, workspaceScope } from '../store/db.ts'
import { isWorkspaceExtract } from '../jobs.ts'
import { workspaceObjectName } from '../../lib/workspace-object-name.ts'
import { pageCorrections, pageMemories } from '../store/records.repository.ts'
import type { MemoryJobDeps } from './context.ts'

const COMPARISON_LIMIT = 10
const CORRECTION_COMPARISON_LIMIT = 50
const COMPARISON_HEADER = 'Active memories citing this page (for comparison, not new evidence):'
const CORRECTION_HEADER =
  'Corrected by the operator on this page. Before finishing, invalidate every active fact that still states an old claim, whichever member holds it, with its old words in outdated. Keep every other record, including unrelated facts of the same project:'
const MORE_MEMORIES =
  'More active memories cite this page. Use memory_search to compare omitted claims before writing.'

export async function readExtractionEntries(
  deps: MemoryJobDeps,
  after?: number,
  limit?: number,
  offset = 0,
) {
  const running = await deps.runningJob()
  if (running?.job.kind !== 'extract') throw new Error('read_entries needs an extract job')
  const { job } = running
  const progress = await extractionProgress(deps.storage, running.jobId)
  const through = progress?.through ?? job.afterEntry
  if (after !== undefined && after > through) {
    throw new Error(`Start within the job's read range through ${through}`)
  }
  const start = Math.max(after ?? job.afterEntry, job.afterEntry)
  const workspaceSource = isWorkspaceExtract(job)
  const sourceId = workspaceSource ? job.sourceWorkspaceId : job.sourceAgentId
  const source = deps.env.AGENTS.getByName(
    workspaceSource ? workspaceObjectName(sourceId) : sourceId,
  )
  const page = workspaceSource
    ? await source.workspaceReadEntries({
        after: start,
        limit: limit ?? 50,
        throughEntry: job.throughEntry,
      })
    : await source.readEntries({
        after: start,
        limit: limit ?? 50,
        throughEntry: job.throughEntry,
      })
  const first = page.entries[0]
  if (
    offset &&
    (!first ||
      offset >= first.text.length ||
      (first.text.codePointAt(offset - 1) ?? 0) > 0xffff ||
      (first.id > through &&
        (first.id !== progress?.partial?.entryId || offset > (progress?.partial?.offset ?? 0))))
  )
    throw new Error('Invalid read_entries continuation offset')

  const continuation = (id: number, position: number) =>
    `(continue with after=${id} offset=${position})`
  const output = toolLines([
    COMPARISON_HEADER,
    CORRECTION_HEADER,
    MORE_MEMORIES,
    continuation(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
  ])
  const entries: EntryText[] = []
  let complete = page.through
  let partial: { entryId: number; offset: number } | undefined
  for (const entry of page.entries) {
    const prefix = `#${entry.id} ${entry.role}: `
    const text = entry === first ? entry.text.slice(offset) : entry.text
    if (output.append(prefix + text)) {
      entries.push({ ...entry, text })
      continue
    }
    complete = entries.at(-1)?.id ?? start
    if (entries.length === 0) {
      const chunk = output.firstChunk(prefix, text)
      entries.push({ ...entry, text: chunk })
      partial = { entryId: entry.id, offset: offset + chunk.length }
    }
    break
  }
  const end = page.end && complete === page.through && !partial
  using config = !workspaceSource && complete > start ? await source.getConfig() : undefined
  const workspaceContext = workspaceSource
    ? await deps.env.AGENTS.getByName(workspaceObjectName(sourceId)).workspaceExtractionContext()
    : undefined
  const comparisonScopes =
    workspaceContext === undefined
      ? []
      : [
          workspaceScope(sourceId),
          ...workspaceContext.members
            .filter((member) => member.status === 'active')
            .map((member) => `agent:${member.agentId}` as const),
        ]
  const corrections =
    workspaceSource && complete > start
      ? await pageCorrections(
          memoryDb(deps.env.MEMORY_DB),
          comparisonScopes,
          sourceId,
          start,
          complete,
          COMPARISON_LIMIT,
        )
      : []
  // A correction may concern a claim from any earlier page.
  const compareAfter = corrections.length > 0 ? 0 : start
  const compareLimit = corrections.length > 0 ? CORRECTION_COMPARISON_LIMIT : COMPARISON_LIMIT
  const memories = workspaceSource
    ? complete > start
      ? await pageMemories(
          memoryDb(deps.env.MEMORY_DB),
          comparisonScopes,
          'workspace',
          sourceId,
          comparisonScopes,
          compareAfter,
          complete,
          compareLimit + 1,
        )
      : []
    : config
      ? await pageMemories(
          memoryDb(deps.env.MEMORY_DB),
          [`agent:${sourceId}`],
          'agent',
          sourceId,
          readableScopes(sourceId, config.sharedSpaces),
          start,
          complete,
          COMPARISON_LIMIT + 1,
        )
      : []
  if (memories.length) {
    output.lines.push(COMPARISON_HEADER)
    for (const [index, memory] of memories.entries()) {
      const line = `- id=${memory.id}${workspaceSource ? ` scope=${memory.scope}` : ''} revision=${memory.revision} kind=${memory.kind} entries=${memory.firstEntry}-${memory.lastEntry}: ${memory.content}`
      if (index === compareLimit || !output.append(line)) {
        output.lines.push(MORE_MEMORIES)
        break
      }
    }
  }
  if (corrections.length) {
    output.lines.push(CORRECTION_HEADER)
    for (const { oldContent, newContent } of corrections) {
      if (!output.append(`- old: ${oldContent} | now: ${newContent}`)) break
    }
  }
  output.lines.push(
    partial
      ? continuation(start, partial.offset)
      : end
        ? `(end of entries, through #${complete})`
        : `(more after #${complete})`,
  )
  await advanceExtractionProgress(deps.storage, {
    jobId: running.jobId,
    through: complete,
    ...(partial && { partial }),
  })
  return {
    entries,
    through: complete,
    end,
    nextOffset: partial?.offset,
    text: output.lines.join('\n'),
  }
}
