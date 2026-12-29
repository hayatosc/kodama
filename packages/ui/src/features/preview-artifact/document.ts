import { artifactFormat, isImage, previewLimit } from '#entities/artifact/index.js'
import { decodeText } from './text.js'
import type { ArtifactMetadata } from '@kodama/agents/protocol'

export function isOfficeDocument({ filename }: ArtifactMetadata): boolean {
  return /\.(?:docx|xlsx|pptx)$/i.test(filename)
}

export function documentLimit(file: ArtifactMetadata): number {
  return previewLimit(isOfficeDocument(file) ? 'PDF' : artifactFormat(file))
}

export function documentText(file: ArtifactMetadata, bytes: Uint8Array): string | undefined {
  const format = artifactFormat(file)
  if (format === undefined || format === 'PDF' || isImage(format)) return undefined
  return bytes.length > documentLimit(file) ? undefined : decodeText(bytes)
}
