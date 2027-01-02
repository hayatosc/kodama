export type WorkspaceFileState = 'uploading' | 'ready' | 'deleting' | 'deleted'

export type WorkspaceFileSourceKind = 'operator' | 'dm_import' | 'work'

export interface WorkspaceFileView {
  fileId: string
  sourceKind: WorkspaceFileSourceKind
  workspaceId: string
  authorAgentId?: string
  sourceWorkId?: string
  sourceMessageId?: string
  filename: string
  mediaType: string
  size: number
  state: WorkspaceFileState
  createdAt: number
  expiresAt: number
}

export interface WorkspaceFileUploadRequest {
  requestId: string
  filename: string
  mediaType: string
  bytes: Uint8Array
}

export interface WorkspaceFileDeleteRequest {
  requestId: string
  fileId: string
}

export interface WorkspaceDmImportRequest {
  requestId: string
  agentId: string
  artifactId: string
}

export interface WorkspaceFileListQuery {
  before?: string
  limit?: number
}

export interface WorkspaceFileDownload {
  file: WorkspaceFileView
  bytes: Uint8Array
}
