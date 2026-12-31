const SITE_PATH = /(?<!\S)(site:[a-z\d.-]+)\/\S*/giu

export function normalizeQuery(query: string): string {
  const normalized = query.trim().replace(SITE_PATH, '$1')
  const length = Array.from(normalized).length
  if (length < 1 || length > 1_000) throw new TypeError('invalid_query')
  return normalized
}

const URL_IN_TEXT =
  /[a-z][a-z\d+.-]*:\/\/|(?:^|[^\w@.-])(?:[a-z\d-]+\.)+[a-z]{2,}\.?(?::\d+)?[/?#][^\s]/iu

export function containsUrl(text: string): boolean {
  return URL_IN_TEXT.test(text)
}

export function normalizeUrl(input: string): string {
  if (
    Array.from(input).length > 4_096 ||
    Array.from(input).some(
      (character) =>
        character <= ' ' || character === String.fromCharCode(127) || character === '\\',
    )
  ) {
    throw new TypeError('invalid_url')
  }
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new TypeError('invalid_url')
  }
  const host = url.hostname.toLowerCase().replace(/\.$/u, '')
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
  ]
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username !== '' ||
    url.password !== '' ||
    url.port !== '' ||
    host.includes(':') ||
    /^\d+\.\d+\.\d+\.\d+$/u.test(host) ||
    !host.includes('.') ||
    host.split('.').some((label) => !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(label)) ||
    reserved.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))
  )
    throw new TypeError('invalid_url')
  url.hostname = host
  url.hash = ''
  const normalized = url.href
  if (Array.from(normalized).length > 4_096) throw new TypeError('invalid_url')
  return normalized
}

export function limitText(value: string, maximum: number): string {
  if (value.length <= maximum) return value
  let end = 0
  for (let count = 0; count < maximum && end < value.length; count++)
    end += (value.codePointAt(end) ?? 0) > 0xffff ? 2 : 1
  return value.slice(0, end)
}

export function boundedText(value: string, maximum: number) {
  const text = limitText(value, maximum)
  return { text, truncated: text.length < value.length }
}

export const LINK_LIMIT = 50

const LINK_LENGTH_LIMIT = 500

export function publicLinks(candidates: Iterable<string>, base?: string): string[] {
  const links = new Set<string>()
  for (const candidate of candidates) {
    if (links.size === LINK_LIMIT) break
    try {
      const url = normalizeUrl(base === undefined ? candidate : new URL(candidate, base).href)
      if (url.length <= LINK_LENGTH_LIMIT) links.add(url)
    } catch {}
  }
  return [...links]
}

const URL_PATTERN = /https?:\/\/[^\s<>"'`)\]}）」』]+/giu

export function urlsInText(text: string, end = text.length): string[] {
  function* candidates() {
    for (const match of text.slice(0, end + 1).matchAll(URL_PATTERN)) {
      if (match.index + match[0].length > end) break
      yield match[0].replace(/[.,;:!?。、]+$/u, '')
    }
  }
  return publicLinks(candidates())
}
