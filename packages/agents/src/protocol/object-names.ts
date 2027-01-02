import type { ReviewSessionKey } from './reviews.ts'

export const WORKSPACE_DIRECTORY_OBJECT_NAME = 'workspace-directory'
export const WORKSPACE_OBJECT_PREFIX = 'workspace:'
export const WORK_OBJECT_PREFIX = 'work:'
export const LOGIN_OBJECT_PREFIX = 'login:'
export const REVIEW_SESSION_OBJECT_PREFIX = 'review:'

export function workspaceObjectName(workspaceId: string): string {
  return `${WORKSPACE_OBJECT_PREFIX}${workspaceId}`
}

export function isWorkspaceObjectName(name: string): boolean {
  return name.startsWith(WORKSPACE_OBJECT_PREFIX)
}

export function workspaceIdFromObjectName(name: string): string {
  if (!isWorkspaceObjectName(name)) throw new TypeError('Not a workspace object')
  return name.slice(WORKSPACE_OBJECT_PREFIX.length)
}

export function workObjectName(agentId: string, workId: string): string {
  return `${WORK_OBJECT_PREFIX}${agentId}:${workId}`
}

export function isWorkObjectName(name: string): boolean {
  return name.startsWith(WORK_OBJECT_PREFIX)
}

export function workObjectAgentId(name: string): string {
  if (!isWorkObjectName(name)) throw new TypeError('Not a work object')
  const rest = name.slice(WORK_OBJECT_PREFIX.length)
  const separator = rest.indexOf(':')
  if (separator <= 0) throw new TypeError('Invalid work object name')
  return rest.slice(0, separator)
}

export function workObjectWorkId(name: string): string {
  if (!isWorkObjectName(name)) throw new TypeError('Not a work object')
  const rest = name.slice(WORK_OBJECT_PREFIX.length)
  const separator = rest.indexOf(':')
  if (separator <= 0 || separator === rest.length - 1)
    throw new TypeError('Invalid work object name')
  return rest.slice(separator + 1)
}

export function reviewSessionObjectName({ repositoryId, number }: ReviewSessionKey): string {
  return `${REVIEW_SESSION_OBJECT_PREFIX}${repositoryId}:${number}`
}

export function isReviewSessionObjectName(name: string): boolean {
  return name.startsWith(REVIEW_SESSION_OBJECT_PREFIX)
}
