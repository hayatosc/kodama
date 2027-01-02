import type { CompletionOutcome } from './completion.ts'

export const MAX_CONTACT_RESULT_BYTES = 64 * 1024

export interface ContactResult {
  outcome: CompletionOutcome
  approvalRequested?: boolean
  text: string
  truncated: boolean
  artifactIds: string[]
}
