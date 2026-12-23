import { AttachmentFilename } from '@kodama/agents/events'
import * as v from 'valibot'
import type { ArtifactMetadata } from '@kodama/agents/protocol'

export { default as ArtifactCard } from './ui/ArtifactCard.svelte'

const metadata = v.object({
  artifactId: v.pipe(v.string(), v.uuid()),
  filename: AttachmentFilename,
  mediaType: v.string(),
  size: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
  createdAt: v.number(),
  expiresAt: v.number(),
})

export function createdArtifact(name: string, result: string): ArtifactMetadata | undefined {
  if (name !== 'create_artifact') return
  try {
    const parsed = v.safeParse(metadata, JSON.parse(result))
    return parsed.success ? parsed.output : undefined
  } catch {
    return undefined
  }
}

export function artifactFormat(file: ArtifactMetadata): 'HTML' | 'Markdown' | undefined {
  const type = file.mediaType.split(';')[0]?.trim().toLowerCase()
  if (type === 'text/html') return 'HTML'
  if (type === 'text/markdown') return 'Markdown'
  if (type !== 'text/plain') return
  if (/\.html?$/i.test(file.filename)) return 'HTML'
  if (/\.(md|markdown)$/i.test(file.filename)) return 'Markdown'
  return
}

export const previewLimit = 512 * 1024
