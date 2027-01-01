import { parseStoredAvatar, type AvatarChoice } from '../../protocol/avatar.ts'
import { parseEnum, parseNullableEnum } from '../../shared/reylo.ts'

export const MANAGEMENT_SOURCES = ['operator', 'system'] as const
export const AGENT_KINDS = ['working', 'dedicated'] as const
export const AGENT_STATUSES = [
  'provisioning',
  'active',
  'pausing',
  'paused',
  'archived',
  'deleting',
  'deleted',
] as const
export const PURGE_STATES = ['management', 'memory', 'archive', 'object', 'done'] as const
export const AUDIT_TARGETS = ['agent', 'system'] as const

export type ManagementDb = D1Database

export interface AgentRow {
  agentId: string
  objectName: string
  kind: (typeof AGENT_KINDS)[number]
  displayName: string
  slug: string | null
  avatar: AvatarChoice | null
  status: (typeof AGENT_STATUSES)[number]
  purgeState: (typeof PURGE_STATES)[number] | null
  purgeAfter: number | null
  currentVersion: number
  appliedVersion: number
  createdAt: number
  updatedAt: number
}

export interface VersionRow {
  agentId: string
  version: number
  settingsJson: string
  schemaVersion: number
  source: (typeof MANAGEMENT_SOURCES)[number]
  comment: string | null
  createdAt: number
}

export function parseAgentRow(row: {
  agentId: string
  objectName: string
  kind: string
  displayName: string
  slug: string | null
  avatarJson: string | null
  status: string
  purgeState: string | null
  purgeAfter: number | null
  currentVersion: number
  appliedVersion: number
  createdAt: number
  updatedAt: number
}): AgentRow {
  const { avatarJson, ...columns } = row
  return {
    ...columns,
    avatar: parseStoredAvatar(avatarJson),
    kind: parseEnum(AGENT_KINDS, row.kind, 'agent kind'),
    status: parseEnum(AGENT_STATUSES, row.status, 'agent status'),
    purgeState: parseNullableEnum(PURGE_STATES, row.purgeState, 'purge state'),
  }
}

export function parseVersionRow(row: {
  agentId: string
  version: number
  settingsJson: string
  schemaVersion: number
  source: string
  comment: string | null
  createdAt: number
}): VersionRow {
  return {
    ...row,
    source: parseEnum(MANAGEMENT_SOURCES, row.source, 'version source'),
  }
}

export function managementDb(d1: D1Database): ManagementDb {
  return d1
}
