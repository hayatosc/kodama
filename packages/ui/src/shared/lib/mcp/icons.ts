const SAFE_ICON_DATA_URL_PATTERN = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/u

const SERVER_RING_CLASSES = [
  'border-agent-blue',
  'border-agent-teal',
  'border-agent-violet',
  'border-agent-green',
  'border-agent-plum',
  'border-agent-orange',
  'border-agent-sky',
  'border-agent-pink',
] as const

/** Allow only worker-canonicalized base64 raster icon data URIs in UI image tags. */
export function isSafeMcpIconDataUrl(value: string | null | undefined): value is string {
  return (
    typeof value === 'string' && value.length <= 128_000 && SAFE_ICON_DATA_URL_PATTERN.test(value)
  )
}

/** Pick 1-2 readable monogram characters from the MCP server display name or hostname. */
export function mcpServerInitials(name: string, endpoint: string): string {
  const trimmed = name.trim()
  let source = trimmed
  if (!source) {
    try {
      source = new URL(endpoint).hostname.replace(/^www\./iu, '')
    } catch {
      source = 'M'
    }
  }
  const first = Array.from(source)[0] ?? 'M'
  return first.toUpperCase()
}

/** Deterministically pick an accent ring token for fallback MCP server badges. */
export function mcpServerRingClass(seed: string): string {
  let hash = 0
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0
  }
  return SERVER_RING_CLASSES[hash % SERVER_RING_CLASSES.length] ?? SERVER_RING_CLASSES[0]
}
