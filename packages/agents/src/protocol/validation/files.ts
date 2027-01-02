import * as v from 'valibot'
import { MAX_ARTIFACT_BYTES } from '../artifacts.ts'
import { AttachmentFilename } from '../attachments.ts'
import { AgentIdSchema, RequestIdSchema } from './common.ts'

export const WorkspaceFileUploadSchema = v.strictObject({
  requestId: RequestIdSchema,
  filename: AttachmentFilename,
  mediaType: v.pipe(v.string(), v.minLength(1), v.maxLength(255), v.regex(/^[\x20-\x7e]+$/)),
  bytes: v.pipe(
    v.instance(Uint8Array),
    v.check((bytes) => bytes.byteLength <= MAX_ARTIFACT_BYTES, 'File exceeds byte limit'),
  ),
})
export const WorkspaceFileDeleteSchema = v.strictObject({
  requestId: RequestIdSchema,
  fileId: v.pipe(v.string(), v.minLength(1), v.maxLength(200)),
})
export const WorkspaceDmImportSchema = v.strictObject({
  requestId: RequestIdSchema,
  agentId: AgentIdSchema,
  artifactId: v.pipe(v.string(), v.minLength(1), v.maxLength(200)),
})
export const WorkspaceFileListQuerySchema = v.strictObject({
  before: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(200))),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100))),
})
