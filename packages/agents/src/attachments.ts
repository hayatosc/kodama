import * as v from 'valibot'

export const MAX_ATTACHMENTS = 4
export const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024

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
  size: v.pipe(v.number(), v.safeInteger(), v.minValue(0), v.maxValue(MAX_ATTACHMENT_BYTES)),
})
export type AttachmentRef = v.InferOutput<typeof AttachmentRef>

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
