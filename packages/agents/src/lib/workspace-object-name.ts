export const WORKSPACE_DIRECTORY_OBJECT_NAME = 'workspace-directory'

export const WORKSPACE_OBJECT_PREFIX = 'workspace:'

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
