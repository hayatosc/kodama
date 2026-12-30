import type { ArtifactMetadata } from '@kodama/agents/protocol'

export { default as ArtifactCard } from './ui/ArtifactCard.svelte'

export const imageTypes = {
  PNG: 'image/png',
  JPEG: 'image/jpeg',
  GIF: 'image/gif',
  WebP: 'image/webp',
  SVG: 'image/svg+xml',
}
export type ImageFormat = keyof typeof imageTypes

const formats = [
  ['HTML', 'text/html', /\.html?$/i],
  ['Markdown', 'text/markdown', /\.(md|markdown)$/i],
  ['CSV', 'text/csv', /\.csv$/i],
  ['PDF', 'application/pdf', /\.pdf$/i],
  ['PNG', imageTypes.PNG, /\.png$/i],
  ['JPEG', imageTypes.JPEG, /\.jpe?g$/i],
  ['GIF', imageTypes.GIF, /\.gif$/i],
  ['WebP', imageTypes.WebP, /\.webp$/i],
  ['SVG', imageTypes.SVG, /\.svg$/i],
] as const
export type ArtifactFormat = (typeof formats)[number][0] | 'テキスト'

const textType = /^(?:text\/|application\/(?:.+\+)?(?:json|xml|yaml|toml|sql|javascript)$)/
const textExtension =
  /\.(?:txt|log|jsonl?|ndjson|ya?ml|toml|ini|conf|env|xml|tsv|sql|sh|py|rb|go|rs|java|kt|swift|c|h|cpp|cs|php|css|scss|[cm]?[jt]sx?|vue|svelte|srt|vtt|ics|tex|diff|patch)$/i

export function isImage(format: ArtifactFormat | undefined): format is ImageFormat {
  return format !== undefined && Object.hasOwn(imageTypes, format)
}

export function artifactFormat(file: ArtifactMetadata): ArtifactFormat | undefined {
  const type = file.mediaType.split(';')[0]?.trim().toLowerCase()
  const generic = type === 'application/octet-stream' || type === 'text/plain'
  const known = formats.find(([, mediaType, extension]) =>
    generic ? extension.test(file.filename) : type === mediaType,
  )?.[0]
  if (known) return known
  return textType.test(type ?? '') || (generic && textExtension.test(file.filename))
    ? 'テキスト'
    : undefined
}

const officeFormats = [
  ['Word', /\.docx?$/i],
  ['Excel', /\.xlsx?$/i],
  ['PowerPoint', /\.pptx?$/i],
] as const

export function isCalendar({ filename }: ArtifactMetadata): boolean {
  return /\.ics$/i.test(filename)
}

export function officeFormat({ filename }: ArtifactMetadata) {
  return officeFormats.find(([, extension]) => extension.test(filename))?.[0]
}

export function previewLimit(format: ArtifactFormat | undefined) {
  return format === 'PDF' || isImage(format) ? 10 * 1024 * 1024 : 512 * 1024
}

export function formatFileSize(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${Math.ceil(size / 1024)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}
