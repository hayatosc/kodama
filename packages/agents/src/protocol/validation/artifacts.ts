import * as v from 'valibot'
import { MAX_ARTIFACT_BYTES } from '../artifacts.ts'
import { AttachmentFilename } from '../attachments.ts'

export const ArtifactUploadSchema = v.strictObject({
  filename: AttachmentFilename,
  mediaType: v.pipe(v.string(), v.minLength(1), v.maxLength(255), v.regex(/^[\x20-\x7e]+$/)),
  bytes: v.pipe(
    v.instance(Uint8Array),
    v.check((bytes) => bytes.byteLength <= MAX_ARTIFACT_BYTES, 'Artifact exceeds byte limit'),
  ),
})
