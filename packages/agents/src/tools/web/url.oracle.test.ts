/**
 * Reference classification for `normalizeUrl`: a URL is public only when every rule passes.
 * @module
 */
import { describe, expect, it } from 'vite-plus/test'
import { normalizeUrl } from './url.ts'

const reserved = [
  'localhost',
  'local',
  'internal',
  'invalid',
  'test',
  'example',
  'onion',
  'home',
  'lan',
  'arpa',
] as const

const label = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u

/** The first rule that fails, or the normalized href when every rule passes. */
function classify(input: string): string | undefined {
  if (
    Array.from(input).length > 4_096 ||
    Array.from(input).some(
      (character) =>
        character <= ' ' || character === String.fromCharCode(127) || character === '\\',
    )
  )
    return undefined
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return undefined
  }
  const host = url.hostname.toLowerCase().replace(/\.$/u, '')
  const labels = host.split('.')
  const dotted = /^\d+\.\d+\.\d+\.\d+$/u.test(host)
  const reservedHost = reserved.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username !== '' ||
    url.password !== '' ||
    url.port !== '' ||
    host.includes(':') ||
    dotted ||
    labels.length < 2 ||
    labels.some((part) => !label.test(part)) ||
    reservedHost
  )
    return undefined
  url.hostname = host
  url.hash = ''
  const normalized = url.href
  if (Array.from(normalized).length > 4_096) return undefined
  return normalized
}

function cases(): string[] {
  const urls: string[] = []
  const schemes = ['http', 'https', 'HTTP', 'file', 'ftp']
  const hosts = [
    'example.com',
    'Example.ORG',
    'example.com.',
    'a.b.example.com',
    'localhost.com',
    'notexample.com',
    'example.com.evil.com',
    'ok.co.uk',
    '日本.jp',
    'host',
    'localhost',
    'a.localhost',
    '127.0.0.1',
    '8.8.8.8',
    '127.1',
    '[::1]',
    'user:pass@example.org',
    'user@example.org',
    '@example.org',
  ]
  const tails = ['/', '/a', '/a?b=1', '/a?b=1#section', ':80/', ':443/', ':444/', ':0443/']
  for (const scheme of schemes) {
    for (const host of hosts) {
      for (const tail of tails) urls.push(`${scheme}://${host}${tail}`)
    }
  }
  for (const suffix of reserved) {
    urls.push(`https://${suffix}/`, `https://a.${suffix}/`, `https://${suffix}.com/`)
  }
  urls.push(
    'https://example.org/\npath',
    'https://example.org\\evil',
    `https://example.org/${'x'.repeat(4_096)}`,
    'https://ex%61mple.org/',
    'http://example。org/',
    'not a url',
    '',
  )
  return urls
}

describe('normalizeUrl classification', () => {
  it('matches the reference table on every generated URL', () => {
    for (const input of cases()) {
      const expected = classify(input)
      if (expected === undefined) {
        expect(() => normalizeUrl(input), input).toThrow('invalid_url')
      } else {
        expect(normalizeUrl(input), input).toBe(expected)
      }
    }
  })
})
