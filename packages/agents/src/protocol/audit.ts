export interface AuditQuery {
  targetId?: string
  action?: string
  source?: 'operator' | 'system'
  from?: number
  to?: number
  search?: string
  before?: number
  limit?: number
}

export interface AuditView {
  seq: number
  opId: string
  at: number
  source: 'operator' | 'system'
  action: string
  targetKind: 'agent' | 'system'
  targetId: string
  detail: Record<string, string | number | boolean | null | string[]>
}

export interface AuditPage {
  entries: AuditView[]
  nextCursor: number | null
}
