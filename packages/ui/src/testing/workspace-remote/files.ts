import { fn } from 'storybook/test'
import { workspaceId } from './fixtures.js'
import type { WorkspaceFileView } from '@kodama/agents/protocol'

export const workspaceFiles = fn(() => ({ current: [], refresh: fn(async () => undefined) }))
const emptyWorkFiles: WorkspaceFileView[] = []
export const workspaceWorkFiles = fn(() => ({
  current: emptyWorkFiles,
  refresh: fn(async () => undefined),
}))
export const uploadWorkspaceFile = fn(async () => ({
  fileId: 'file-1',
  workspaceId,
  sourceKind: 'operator' as const,
  filename: 'note.txt',
  mediaType: 'text/plain',
  size: 1,
  state: 'ready' as const,
  createdAt: 1,
  expiresAt: Date.now() + 86_400_000,
}))
export const workspaceFile = fn(() => ({
  current: null,
  refresh: fn(async () => undefined),
}))
export const downloadWorkspaceFile = fn(async () => new TextEncoder().encode('file'))
export const deleteWorkspaceFile = fn(async () => undefined)
export const importWorkspaceDmArtifact = fn(async () => ({
  fileId: 'file-2',
  workspaceId,
  sourceKind: 'dm_import' as const,
  filename: 'dm.txt',
  mediaType: 'text/plain',
  size: 1,
  state: 'ready' as const,
  createdAt: 1,
  expiresAt: Date.now() + 86_400_000,
}))
export const agentArtifacts = fn(() => ({ current: [], refresh: fn(async () => undefined) }))
