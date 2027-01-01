/**
 * Safe MCP `serverInfo.icons` resolution and validation.
 * Icons are fetched without credentials, bounded in size, restricted to the server's origin or
 * inline data URIs, and checked by raster magic bytes before storage in D1.
 *
 * @module
 */
import { encodeBase64Bytes, rasterMime } from '../../../shared/raster.ts'
import { isRecord } from '../../../shared/record.ts'
import { readBody } from '../../../shared/http/stream.ts'
import { normalizeUrl } from '../../../shared/http/url.ts'

export const MCP_ICON_MAX_BYTES = 65_536
const MCP_ICON_DATA_URI_MAX_LENGTH = 96_000
const MCP_ICON_CANDIDATE_LIMIT = 3
const MCP_ICON_TIMEOUT_MS = 3_000

export type McpRasterIconMime = NonNullable<ReturnType<typeof rasterMime>>

interface IconCandidate {
  src: string
  mimeType?: string
  theme?: string
}

/** Detect supported raster image formats exclusively from leading magic bytes. */
export const detectRasterIconMime = rasterMime

function decodeBase64Bytes(base64: string): Uint8Array | null {
  try {
    const binary = atob(base64)
    if (binary.length === 0 || binary.length > MCP_ICON_MAX_BYTES) return null
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    return bytes
  } catch {
    return null
  }
}

function toCanonicalDataUrl(bytes: Uint8Array): string | null {
  if (bytes.byteLength === 0 || bytes.byteLength > MCP_ICON_MAX_BYTES) return null
  const mime = detectRasterIconMime(bytes)
  if (!mime) return null
  return `data:${mime};base64,${encodeBase64Bytes(bytes)}`
}

function selectCandidates(rawIcons: readonly unknown[] | undefined): IconCandidate[] {
  if (!Array.isArray(rawIcons) || rawIcons.length === 0) return []
  const candidates: IconCandidate[] = []
  for (const entry of rawIcons) {
    if (!isRecord(entry) || typeof entry.src !== 'string') continue
    const src = entry.src.trim()
    if (src.length === 0) continue
    const mimeType =
      typeof entry.mimeType === 'string' ? entry.mimeType.trim().toLowerCase() : undefined
    if (mimeType?.startsWith('image/svg')) continue
    const theme = typeof entry.theme === 'string' ? entry.theme.trim().toLowerCase() : undefined
    candidates.push({ src, mimeType, theme })
  }
  candidates.sort((a, b) => Number(a.theme === 'dark') - Number(b.theme === 'dark'))
  return candidates.slice(0, MCP_ICON_CANDIDATE_LIMIT)
}

function resolveDataUriIcon(src: string): string | null {
  if (src.length > MCP_ICON_DATA_URI_MAX_LENGTH) return null
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]+={0,2})$/iu.exec(src)
  if (!match) return null
  const declared = match[1]?.trim().toLowerCase()
  const base64 = match[2]
  if (!declared || !base64 || declared.startsWith('image/svg')) return null
  const bytes = decodeBase64Bytes(base64)
  if (!bytes) return null
  return toCanonicalDataUrl(bytes)
}

async function fetchSameOriginIcon(
  endpointUrl: URL,
  src: string,
  signal: AbortSignal,
): Promise<string | null> {
  let iconUrl: URL
  try {
    iconUrl = new URL(normalizeUrl(src))
  } catch {
    return null
  }
  if (iconUrl.protocol !== 'https:' || iconUrl.origin !== endpointUrl.origin) return null

  const iconSignal = AbortSignal.any([signal, AbortSignal.timeout(MCP_ICON_TIMEOUT_MS)])
  try {
    const response = await fetch(iconUrl.href, {
      method: 'GET',
      headers: { Accept: 'image/png, image/webp, image/jpeg' },
      redirect: 'error',
      signal: iconSignal,
    })
    if (!response.ok) return null
    const bytes = await readBody(response, MCP_ICON_MAX_BYTES, iconSignal)
    return toCanonicalDataUrl(bytes)
  } catch {
    return null
  }
}

/**
 * Resolve the first valid raster icon from `serverInfo.icons` into a canonical base64 data URL.
 * Returns `null` when unavailable or invalid; icon lookup never fails MCP tool discovery.
 */
export async function resolveMcpServerIcon(
  endpoint: string,
  rawIcons: readonly unknown[] | undefined,
  signal: AbortSignal,
): Promise<string | null> {
  const candidates = selectCandidates(rawIcons)
  if (candidates.length === 0) return null

  let endpointUrl: URL
  try {
    endpointUrl = new URL(endpoint)
  } catch {
    return null
  }

  for (const candidate of candidates) {
    if (signal.aborted) break
    if (candidate.src.startsWith('data:')) {
      const resolved = resolveDataUriIcon(candidate.src)
      if (resolved) return resolved
      continue
    }
    const resolved = await fetchSameOriginIcon(endpointUrl, candidate.src, signal)
    if (resolved) return resolved
  }
  return null
}
