const UUID_V7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const BASE64URL_22_PATTERN = /^[A-Za-z0-9_-]{22}$/

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(16)
  for (let i = 0; i < 16; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = ''
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function fromBase64Url(token: string): Uint8Array | undefined {
  if (!BASE64URL_22_PATTERN.test(token)) return undefined
  const base64 = `${token.replaceAll('-', '+').replaceAll('_', '/')}==`
  let binary: string
  try {
    binary = atob(base64)
  } catch {
    return undefined
  }
  if (binary.length !== 16) return undefined
  const bytes = new Uint8Array(16)
  for (let i = 0; i < 16; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function encodeAgentId(agentId: string): string {
  const normalized = agentId.toLowerCase()
  if (!UUID_V7_PATTERN.test(normalized)) {
    throw new Error(`Expected a UUIDv7 agent ID, received: ${agentId}`)
  }
  return toBase64Url(hexToBytes(normalized.replaceAll('-', '')))
}

export function decodeAgentId(token: string): string | undefined {
  const bytes = fromBase64Url(token)
  if (!bytes) return undefined
  // Reject non-canonical trailing bits that decode to the same 16 bytes.
  if (toBase64Url(bytes) !== token) return undefined
  const hex = bytesToHex(bytes)
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  return UUID_V7_PATTERN.test(uuid) ? uuid : undefined
}

export function agentPath(agentId: string): `/agents/${string}` {
  return `/agents/${encodeAgentId(agentId)}`
}
