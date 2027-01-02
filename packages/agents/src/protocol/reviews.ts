import type { Message, Tool } from '@earendil-works/pi-ai'

export interface ReviewSettings {
  provider: string
  modelId: string
}

export interface ReviewTurnRequest extends ReviewSettings {
  systemPrompt: string
  messages: Message[]
  tools: Tool[]
}

export interface ReviewFinding {
  id: string
  severity: 'high' | 'medium' | 'low'
  path: string
  line: number
  message: string
  state: 'open' | 'fixed' | 'rejected'
  evidence?: string
}

export type ReviewProgress = { phase: 'diff' | 'initial' | 'trace' | 'sweep' | 'publish' }

export interface ReviewMetrics {
  turns: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number
  files: number
  lines: number
  reusedTurns: number
}

export interface ReviewRun extends ReviewSettings {
  metrics?: ReviewMetrics
  repo: string
  number: number
  title: string
  head: string
  startedAt: string
  updatedAt: string
  result:
    | ReviewProgress
    | { failed: true }
    | { findings: ReviewFinding[]; skipped?: 'review_diff_too_large' }
}

export type ReviewSummary = Omit<ReviewRun, 'result' | 'metrics'> & {
  result:
    | ReviewProgress
    | { failed: true }
    | { total: number; open: number; skipped?: 'review_diff_too_large' }
}

export type ReviewFindingsRequest = Pick<ReviewRun, 'repo' | 'number' | 'startedAt' | 'updatedAt'>

export const REVIEW_LEASE_MS = 45 * 60_000
export const REVIEW_DIFF_BYTES = 12_000_000

export interface ReviewSessionKey {
  repositoryId: string
  number: number
  runId: string
  attempt: string
}

export type ReviewComment = Omit<ReviewFinding, 'state' | 'evidence'> & {
  side: 'LEFT' | 'RIGHT'
  suggestion?: string
}

export interface ReviewLookup {
  name: 'read' | 'grep' | 'find' | 'ls'
  args: Record<string, string | number | boolean>
}

export interface ReviewLookupResult {
  text: string
  isError?: boolean
  headPath?: string
  start?: number
  end?: number
}

export interface ReviewPatch {
  path: string
  patch: string
  modified: boolean
}

export type ReviewPrior = ReviewFinding & { side?: 'LEFT' | 'RIGHT' }

export type ReviewStep =
  | {
      op: 'begin'
      settings: ReviewSettings
      ci: string
      prior?: ReviewPrior[]
    }
  | { op: 'diff'; nonce: string; base: string; files: ReviewPatch[]; incremental?: boolean }
  | { op: 'oversized'; nonce: string }
  | { op: 'results'; nonce: string; results: ReviewLookupResult[] }

export type ReviewStepResult =
  | { phase: 'diff'; nonce: string }
  | {
      phase: 'initial' | 'trace' | 'sweep'
      nonce: string
      commands: ReviewLookup[]
      metrics?: ReviewMetrics
    }
  | { phase: 'publish'; metrics?: ReviewMetrics }

export type ReviewSessionRequest = ReviewSessionKey &
  (
    | { op: 'start'; head: string; pull?: { repo: string; title: string; base: string } }
    | { op: 'read' }
    | { op: 'publish'; findings?: ReviewComment[]; metrics?: ReviewMetrics }
    | { op: 'complete'; head: string; base?: string; delivered?: string[] }
    | { op: 'stop'; reported?: true }
  )

export interface ReviewSessionState {
  settings?: ReviewSettings
  metrics?: ReviewMetrics
  lastCompletedBase?: string
  base?: string
  timedOutRepo?: string
  inferenceDeadline?: number
  startedAt: string
  head: string
  lastCompletedHead?: string
  readyToPublish?: boolean
  skipped?: 'review_diff_too_large'
  pending?: ReviewComment[]
  delivered?: string[]
  active: boolean
}
