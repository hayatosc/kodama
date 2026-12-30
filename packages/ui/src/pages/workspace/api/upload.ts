import { AttachmentRef } from '@kodama/agents/events'
import * as v from 'valibot'
import { upload, type UploadOptions } from '#shared/api/upload.js'
import type { WorkspaceFileView } from '@kodama/agents/protocol'

const SharedFile = v.custom<WorkspaceFileView>(
  (value) => typeof value === 'object' && value !== null && 'fileId' in value,
)

export async function uploadAttachment(
  agentId: string,
  file: File,
  options?: UploadOptions,
): Promise<AttachmentRef> {
  const query = new URLSearchParams({ name: file.name, type: file.type })
  return v.parse(
    AttachmentRef,
    await upload(`/api/agents/${agentId}/files?${query}`, file, options),
  )
}

/** Repeating an upload with its request ID returns the file that was already shared. */
export async function uploadWorkspaceFile(
  { workspaceId, requestId, file }: { workspaceId: string; requestId: string; file: File },
  options?: UploadOptions,
): Promise<WorkspaceFileView> {
  const query = new URLSearchParams({ name: file.name, type: file.type, request: requestId })
  return v.parse(
    SharedFile,
    await upload(`/api/workspaces/${workspaceId}/files?${query}`, file, options),
  )
}
