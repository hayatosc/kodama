export type CompletionOutcome = 'succeeded' | 'failed' | 'cancelled' | 'unanswered'

export interface CompletionReference {
  source: 'contact' | 'schedule' | 'mcp' | 'outbox' | 'approval'
  sourceId: string
}

export interface CompletionNotice extends CompletionReference {
  outcome: CompletionOutcome
  summary: string
  details?: string
  artifactIds: string[]
  deliveryState?: 'pending' | 'dispatched' | 'suppressed'
  deliverAfter?: number
}
