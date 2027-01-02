import type { MemoryJob } from '../../protocol/memory-jobs.ts'

export {
  extractSourceId,
  isWorkspaceExtract,
  JOB_PRIORITY,
  jobId,
  MemoryJobSchema,
  parseMemoryJob,
} from '../../protocol/memory-jobs.ts'
export type { JobOutcome, JobStatus, MemoryJob, MemoryJobKind } from '../../protocol/memory-jobs.ts'

export interface DeclinedJobs {
  declined: number
  running: boolean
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

export const MEMORY_AGENT_NAME = 'kodama:memory'

export const MEMORY_AGENT_ID = '00000000-0000-7000-8000-00000000000a'
