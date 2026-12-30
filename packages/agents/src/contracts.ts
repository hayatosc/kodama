export const DAILY_MAINTENANCE_CRON = '17 3 * * *'
export const MAX_ARTIFACT_BYTES = 10 * 1024 * 1024
export const MAX_CODE_OUTPUT_FILES = 4
export const EXTENSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
export const ARTIFACT_TRASH_MS = 7 * 24 * 60 * 60 * 1000
export const MAX_CONTACT_RESULT_BYTES = 64 * 1024
export const MAX_NOTIFICATION_SUMMARY_BYTES = 2048
export const MAX_OUTBOX_DETAILS_BYTES = 16 * 1024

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

/** Text, a table, a heading, or an item of a list with the number or bullet Word gives it. */
export type OfficePreviewBlock =
  | string
  | string[][]
  | { heading: number; text: string }
  | { label: string; depth: number; text: string }

export interface OfficePreviewSection {
  title?: string
  hidden?: boolean
  charts?: string[]
  rows?: string[][]
  rowNumbers?: number[]
  blocks?: OfficePreviewBlock[]
  notes?: string
  footnotes?: string
  comments?: { author: string; on?: string; text: string; resolved: boolean }[]
  changes?: { author: string; kind: 'inserted' | 'deleted'; text: string }[]
}

export interface OfficePreview {
  kind: 'document' | 'workbook' | 'slides'
  complete: boolean
  sections: OfficePreviewSection[]
}

/** A deleted file can still be brought back; one that is gone cannot. */
export type ArtifactAvailability = 'available' | 'deleted' | 'gone'

export interface ArtifactMetadata {
  artifactId: string
  filename: string
  mediaType: string
  size: number
  createdAt: number
  expiresAt: number
}

export interface ArtifactUpload {
  filename: string
  mediaType: string
  bytes: Uint8Array
}

export interface ContactResult {
  outcome: CompletionOutcome
  approvalRequested?: boolean
  text: string
  truncated: boolean
  artifactIds: string[]
}

export interface AgentNotification extends CompletionNotice {
  seq: number
  createdAt: number
  expiresAt: number
  readAt: number | null
}

export interface NotificationQuery {
  before?: number
  unreadOnly?: boolean
  limit?: number
}

export interface NotificationRead {
  seq: number
}

export interface NotificationItem extends AgentNotification {
  referenceState: 'available' | 'unavailable' | 'expired'
  targetAgentId?: string
  toolName?: string
}

export interface NotificationPage {
  notifications: NotificationItem[]
  nextBefore?: number
}
