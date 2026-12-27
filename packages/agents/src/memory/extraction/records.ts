import type { MemoryJob } from '../jobs.ts'
import type { RecordKind, Scope } from '../store/db.ts'
import type { NewRecord, RecordEvidence } from '../store/records.service.ts'

export function jobScope(job: MemoryJob): Scope {
  switch (job.kind) {
    case 'remember':
    case 'extract':
      return `agent:${job.sourceAgentId}`
    case 'consolidate':
      return job.scope
  }
}

function sourceAgentOf(job: MemoryJob, scope: Scope): string {
  if ('sourceAgentId' in job) return job.sourceAgentId
  if (scope.startsWith('workspace:')) return 'memory'
  return scope.slice(scope.indexOf(':') + 1)
}

interface RecordArgs {
  kind: RecordKind
  content: string
  importance?: number
  sourceEntryFrom?: number
  sourceEntryTo?: number
  overrides?: string
}

export function recordEvidence(
  job: MemoryJob,
  args: Pick<RecordArgs, 'sourceEntryFrom' | 'sourceEntryTo'>,
): RecordEvidence {
  const scope = jobScope(job)
  const base = { scope, sourceAgentId: sourceAgentOf(job, scope) }
  switch (job.kind) {
    case 'remember':
      return { ...base, origin: 'remember', sourceEntries: job.sourceEntries }
    case 'extract': {
      const from = args.sourceEntryFrom
      const to = args.sourceEntryTo ?? from
      if (from === undefined || to === undefined || from <= job.afterEntry || to < from) {
        throw new Error(`Cite the entries after ${job.afterEntry} that support the record`)
      }
      return { ...base, origin: 'extraction', sourceEntries: { from, to } }
    }
    case 'consolidate':
      return { ...base, origin: 'consolidation' }
  }
}

export function recordFor(job: MemoryJob, args: RecordArgs, now: number): NewRecord {
  const evidence = recordEvidence(job, args)
  if (args.overrides !== undefined && !evidence.scope.startsWith('agent:')) {
    throw new Error('Only an agent record can override a shared record')
  }
  return {
    ...evidence,
    kind: args.kind,
    content: args.content.trim(),
    importance: args.importance,
    ...(args.overrides === undefined ? {} : { overrides: args.overrides }),
    observedAt: now,
  }
}
