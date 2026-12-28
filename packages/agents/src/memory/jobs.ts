import * as v from 'valibot'
import { AgentIdSchema } from '../validation.ts'
import { isScope } from './store/db.ts'
import type { Scope } from './store/db.ts'
import { sha256Hex } from '../lib/hash.ts'

const ScopeSchema = v.custom<Scope>(
  isScope,
  'scope must be agent:<id>, shared:<space>, or workspace:<id>',
)
const EntryIdSchema = v.pipe(v.number(), v.integer(), v.minValue(0))

const MemoryJobSchema = v.variant('kind', [
  v.object({
    kind: v.literal('remember'),
    sourceAgentId: AgentIdSchema,
    /** Set when the owner asked in a workspace; sourceEntries then number its messages. */
    sourceWorkspaceId: v.optional(AgentIdSchema),
    /** The owner's own words asked for it in the direct chat. */
    ownerAsked: v.optional(v.boolean()),
    content: v.pipe(v.string(), v.minLength(1), v.maxLength(2_000)),
    sourceEntries: v.object({ from: EntryIdSchema, to: EntryIdSchema }),
  }),
  v.object({
    kind: v.literal('extract'),
    sourceAgentId: AgentIdSchema,
    afterEntry: EntryIdSchema,
    throughEntry: v.optional(EntryIdSchema),
  }),
  v.object({
    kind: v.literal('extract'),
    sourceKind: v.literal('workspace'),
    sourceWorkspaceId: AgentIdSchema,
    afterEntry: EntryIdSchema,
    throughEntry: v.optional(EntryIdSchema),
  }),
  v.object({
    kind: v.literal('consolidate'),
    scope: ScopeSchema,
    day: v.pipe(v.string(), v.regex(/^\d{4}-\d{2}-\d{2}$/)),
  }),
])

export type MemoryJob = v.InferOutput<typeof MemoryJobSchema>
type JobKind = MemoryJob['kind']
export type JobOutcome = 'persisted' | 'declined' | 'conflict' | 'failed'

export interface DeclinedJobs {
  declined: number
  running: boolean
}

export interface JobStatus {
  jobId: string
  kind: JobKind
  status: 'queued' | 'running' | 'settled'
  outcome?: JobOutcome
  attempts: number
}

export const JOB_PRIORITY: Record<JobKind, number> = {
  remember: 0,
  extract: 1,
  consolidate: 2,
}

export function jobId(job: MemoryJob): Promise<string> {
  switch (job.kind) {
    case 'remember':
      return sha256Hex(
        JSON.stringify([
          job.kind,
          job.sourceAgentId,
          job.sourceEntries.from,
          job.sourceEntries.to,
          job.content,
          ...(job.sourceWorkspaceId === undefined ? [] : [job.sourceWorkspaceId]),
        ]),
      )
    case 'extract':
      return isWorkspaceExtract(job)
        ? sha256Hex(
            JSON.stringify([
              job.kind,
              'workspace',
              job.sourceWorkspaceId,
              job.afterEntry,
              job.throughEntry,
            ]),
          )
        : sha256Hex(JSON.stringify([job.kind, job.sourceAgentId, job.afterEntry, job.throughEntry]))
    case 'consolidate':
      return sha256Hex(JSON.stringify([job.kind, job.scope, job.day]))
  }
}

export function extractionJobs(
  sourceAgentId: string,
  checkpoint: number,
  throughEntry: number,
): MemoryJob[] {
  return throughEntry > checkpoint
    ? [{ kind: 'extract', sourceAgentId, afterEntry: checkpoint, throughEntry }]
    : []
}

export function workspaceExtractionJobs(
  workspaceId: string,
  checkpoint: number,
  throughEntry: number,
): MemoryJob[] {
  return throughEntry > checkpoint
    ? [
        {
          kind: 'extract',
          sourceKind: 'workspace',
          sourceWorkspaceId: workspaceId,
          afterEntry: checkpoint,
          throughEntry,
        },
      ]
    : []
}

export function isWorkspaceExtract(
  job: MemoryJob,
): job is Extract<MemoryJob, { kind: 'extract'; sourceKind: 'workspace' }> {
  return job.kind === 'extract' && 'sourceKind' in job && job.sourceKind === 'workspace'
}

export function sourceWorkspaceId(job: MemoryJob): string | undefined {
  return 'sourceWorkspaceId' in job ? job.sourceWorkspaceId : undefined
}

export function askedByOwner(job: Extract<MemoryJob, { kind: 'remember' }>): boolean {
  return job.ownerAsked === true || job.sourceWorkspaceId !== undefined
}

export function extractSourceId(job: Extract<MemoryJob, { kind: 'extract' }>): string {
  return isWorkspaceExtract(job) ? job.sourceWorkspaceId : job.sourceAgentId
}

export function parseMemoryJob(value: unknown): MemoryJob {
  const result = v.safeParse(MemoryJobSchema, value, { abortEarly: true })
  if (result.success) return result.output
  throw new TypeError(result.issues[0].message)
}

export const MEMORY_AGENT_NAME = 'kodama:memory'

export const MEMORY_AGENT_ID = '00000000-0000-7000-8000-00000000000a'
