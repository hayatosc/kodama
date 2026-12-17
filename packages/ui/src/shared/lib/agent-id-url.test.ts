import { describe, expect, it } from 'vite-plus/test'
import { agentPath, decodeAgentId, encodeAgentId } from './agent-id-url.js'

const AGENT_ID = '0195a3f1-7c2b-7d4e-8f12-3456789abcde'
const UPPER_AGENT_ID = AGENT_ID.toUpperCase()
const UUID_V4 = '550e8400-e29b-41d4-a716-446655440000'

describe('agent-id-url', () => {
  it('encodes a UUIDv7 to a 22-character unpadded base64url string and decodes it back', () => {
    const encoded = encodeAgentId(AGENT_ID)
    expect(encoded).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(decodeAgentId(encoded)).toBe(AGENT_ID)
    expect(encodeAgentId(UPPER_AGENT_ID)).toBe(encoded)
    expect(agentPath(AGENT_ID)).toBe(`/agents/${encoded}`)
  })

  it('rejects non-UUIDv7 inputs on encode', () => {
    expect(() => encodeAgentId(UUID_V4)).toThrow()
    expect(() => encodeAgentId('not-a-uuid')).toThrow()
  })

  it('rejects malformed, non-canonical, and non-UUIDv7 tokens on decode', () => {
    const encoded = encodeAgentId(AGENT_ID)
    expect(decodeAgentId('')).toBeUndefined()
    expect(decodeAgentId(AGENT_ID)).toBeUndefined()
    expect(decodeAgentId(`${encoded}==`)).toBeUndefined()
    expect(decodeAgentId(encoded.slice(0, -1))).toBeUndefined()
    // Flip a non-canonical trailing padding bit in the final base64url character.
    const last = encoded.at(-1)
    const nonCanonical = `${encoded.slice(0, -1)}${last === 'B' ? 'C' : 'B'}`
    expect(decodeAgentId(nonCanonical)).toBeUndefined()
    // Encode a valid UUIDv4 byte sequence directly to verify version rejection.
    const v4Bytes = new Uint8Array([
      0x55, 0x0e, 0x84, 0x00, 0xe2, 0x9b, 0x41, 0xd4, 0xa7, 0x16, 0x44, 0x66, 0x55, 0x44, 0x00,
      0x00,
    ])
    const v4Token = btoa(String.fromCharCode(...v4Bytes))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '')
    expect(decodeAgentId(v4Token)).toBeUndefined()
  })
})
