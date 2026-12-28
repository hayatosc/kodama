import { int, num, oneOf, opt, str, type Schema, type Static } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import type { ToolExecutionApi, ToolRegistration } from '@earendil-works/pi-durable'
import type { MemoryJobDeps } from '../../../memory/extraction/context.ts'
import { executeJobOperation } from '../../../memory/extraction/operations.ts'
import type { JobClaims } from '../../../memory/extraction/operations.ts'
import type { MemoryJob } from '../../../memory/jobs.ts'
import type { MemoryRecord } from '../../../memory/store/db.ts'
import type { Operation } from '../../../memory/store/records.service.ts'
import type { OperationResult } from '../../../memory/store/statements.repository.ts'

export const KIND = oneOf(['fact', 'instruction', 'event', 'task'])
export const CONTENT = str({ minLength: 1, maxLength: 2_000 })
export const IMPORTANCE = opt(num({ minimum: 0, maximum: 1 }))
export const OVERRIDES = opt(
  str({
    minLength: 1,
    description:
      'ID of a shared default with required=false that this record replaces for this agent only',
  }),
)
export const ENTRY = opt(int({ minimum: 0, description: 'Entry ID; extraction cites its entries' }))

export function text(value: string) {
  return { output: [{ type: 'text' as const, text: value }] }
}

export function formatRecords(records: readonly MemoryRecord[]): string {
  if (records.length === 0) return 'No matching records.'
  return records
    .map(
      (record) =>
        `- id=${record.id} revision=${record.revision} scope=${record.scope} kind=${record.kind}` +
        ` required=${record.required} entries<=${record.sourceEntryTo ?? '-'}: ${record.content}`,
    )
    .join('\n')
}

export function describe(result: OperationResult & { replayed: boolean }): string {
  switch (result.status) {
    case 'applied':
      return `applied ${result.recordId}`
    case 'declined':
      return 'declined'
    case 'stale':
      return 'stale: the record rests on newer entries; the candidate was declined'
    case 'conflict':
      if (result.reason === 'other_scope') {
        return 'conflict (other_scope): do not retry against this record. For an agent-specific exception to a shared default returned by memory_search with required=false, use memory_write with overrides set to its id. Never override a required shared record.'
      }
      return `conflict (${result.reason}): search again and retry against the current record`
  }
}

export function writingTool<P extends Schema>(
  deps: MemoryJobDeps,
  definition: {
    name: string
    description: string
    parameters: P
    operation: (args: Static<P>, job: MemoryJob, now: number) => Operation
    claims?: (args: Static<P>) => JobClaims
  },
): ToolRegistration {
  return defineTool({
    name: definition.name,
    description: definition.description,
    parameters: definition.parameters,
    replay: 'safe',
    execute: async (args, api: ToolExecutionApi) => {
      const result = await executeJobOperation(
        deps,
        api.callId,
        (job, now) => definition.operation(args, job, now),
        definition.claims?.(args),
      )
      return text(describe(result))
    },
  })
}
