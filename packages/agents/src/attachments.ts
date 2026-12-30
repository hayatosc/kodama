import * as v from 'valibot'
import { MAX_ARTIFACT_BYTES } from './contracts.ts'

export const MAX_ATTACHMENTS = 4
/** All files of one message together; each one is also bounded by MAX_ARTIFACT_BYTES. */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
/** Images held in memory at once to show them to a model. */
export const MAX_SHOWN_IMAGE_BYTES = 4 * 1024 * 1024

export const AttachmentIds = v.pipe(
  v.array(v.pipe(v.string(), v.uuid())),
  v.minLength(1),
  v.maxLength(MAX_ATTACHMENTS),
  v.check((ids) => new Set(ids).size === ids.length),
)

export const AttachmentFilename = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(255),
  v.check((name) => {
    for (const char of name)
      if (char < ' ' || char === '\u007f' || char === '/' || char === '\\') return false
    return true
  }, 'Invalid artifact filename'),
)

export const AttachmentRef = v.object({
  artifactId: v.pipe(v.string(), v.uuid()),
  filename: AttachmentFilename,
  size: v.pipe(v.number(), v.safeInteger(), v.minValue(0), v.maxValue(MAX_ARTIFACT_BYTES)),
})
export type AttachmentRef = v.InferOutput<typeof AttachmentRef>

const Artifact = v.object({
  artifactId: v.pipe(v.string(), v.uuid()),
  filename: AttachmentFilename,
  mediaType: v.string(),
  size: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
  createdAt: v.number(),
  expiresAt: v.number(),
})
const ArtifactDetails = v.object({
  artifacts: v.pipe(
    v.array(Artifact),
    v.check((files) => new Set(files.map((file) => file.artifactId)).size === files.length),
  ),
})

export function outputArtifacts(message: Record<string, unknown>) {
  if (message['role'] !== 'toolResult' || message['isError'] !== false) return
  const result = v.safeParse(ArtifactDetails, message['details'])
  if (result.success) return result.output.artifacts
  if (message['toolName'] !== 'create_artifact') return
  const content = v.safeParse(
    v.tuple([v.object({ type: v.literal('text'), text: v.string() })]),
    message['content'],
  )
  if (!content.success) return
  const legacy = v.safeParse(v.pipe(v.string(), v.parseJson(), Artifact), content.output[0].text)
  return legacy.success ? [legacy.output] : undefined
}

const AttachedInput = v.strictTuple([
  v.strictObject({
    type: v.literal('text'),
    text: v.string(),
    kodamaAttachments: v.pipe(v.array(AttachmentRef), v.minLength(1), v.maxLength(MAX_ATTACHMENTS)),
  }),
])

export function attachedInput(content: unknown) {
  if (!Array.isArray(content) || !v.is(AttachedInput, content)) return undefined
  return { text: content[0].text, attachments: content[0].kodamaAttachments }
}
