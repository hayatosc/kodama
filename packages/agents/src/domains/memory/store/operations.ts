import type { RecordKind, RecordOrigin, Scope } from './db.ts'

export interface NewRecord {
  scope: Scope
  kind: RecordKind
  content: string
  origin: RecordOrigin
  sourceKind?: 'agent' | 'workspace' | 'memory'
  sourceAgentId: string
  sourceMeta?: string
  operatorEdit?: boolean
  sourceEntries?: { from: number; to: number }
  importance?: number
  pinned?: boolean
  overrides?: string
  required?: boolean
  observedAt: number
  /** When the cited entry was said; compares evidence across sources. */
  evidenceAt?: number
}

export type RecordEvidence = Pick<
  NewRecord,
  | 'scope'
  | 'origin'
  | 'sourceKind'
  | 'sourceAgentId'
  | 'sourceMeta'
  | 'sourceEntries'
  | 'evidenceAt'
> & { operatorEdit?: boolean }

export type Operation =
  | { type: 'write'; record: NewRecord }
  | { type: 'supersede'; oldId: string; oldRevision: number; record: NewRecord }
  | {
      type: 'invalidate'
      id: string
      revision: number
      reason: string
      evidence: RecordEvidence
    }
  | { type: 'decline'; candidate: string; reason: string }
  | {
      type: 'move'
      oldId: string
      oldRevision: number
      record: NewRecord
      reason: string
    }
  | {
      type: 'checkpoint'
      agentId: string
      lastEntryId: number
      sourceKind?: 'agent' | 'workspace'
    }
