import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { samplePdf } from '../../testing/pdf.ts'
import { env } from 'cloudflare:workers'
import { createPdfReader } from '../pdf/read.ts'
import { fetchPage as fetchPageWith } from './fetch.ts'

const readPdf = createPdfReader(env.CODE_LOADER, 'fetch')
const fetchPage = (url: string, maximum?: number, signal?: AbortSignal) =>
  fetchPageWith(url, readPdf, maximum, signal)

afterEach(() => vi.restoreAllMocks())

describe('fetchPage', () => {
  it('keeps complete links but excludes a URL cut off by the character limit', async () => {
    const url = 'https://example.org/'
    const text = url + ' 🌲'.repeat(480) + ' ' + url + 'chapter'
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(text, { headers: { 'content-type': 'text/plain' } }),
    )
    const page = await fetchPage(url, Array.from(text).length - 3)
    expect(page.truncated).toBe(true)
    expect(page.text.endsWith('chap')).toBe(true)
    expect(page.links).toEqual([url])
  })

  it('uses only GET and extracts article without hidden or executable content', async () => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(
          '<html><head><title>Title</title></head><body><nav>menu</nav><main>Main</main><article><h1>Heading</h1><p>Visible</p><p hidden>secret</p><script>attack()</script><form>input</form><div style="display:none">hidden</div></article></body></html>',
          { headers: { 'content-type': 'text/html;charset=utf-8' } },
        ),
      )
    const result = await fetchPage('https://example.org/#fragment')
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith(
      'https://example.org/',
      expect.objectContaining({ method: 'GET', redirect: 'manual' }),
    )
    expect(result.title).toBe('Title')
    expect(result.text).toContain('Heading')
    expect(result.text).toContain('Visible')
    for (const value of ['Main', 'menu', 'secret', 'attack', 'input', 'hidden'])
      expect(result.text).not.toContain(value)
    expect(result.dnsCount).toBe(0)
  })
  it.each([
    ['http://example.org/', 'redirect_downgrade'],
    ['https://127.0.0.1/', 'invalid_url'],
    ['https://service.internal/', 'invalid_url'],
    ['//127.0.0.1/', 'invalid_url'],
    ['http://[::1]/', 'invalid_url'],
    ['http://[::ffff:127.0.0.1]/', 'invalid_url'],
    ['http://2130706433/', 'invalid_url'],
    ['http://127%2e0%2e0%2e1/', 'invalid_url'],
  ] as const)('rejects redirect to %s as %s without a second send', async (location, error) => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 302, headers: { location } }))
    await expect(fetchPage('https://example.org/')).rejects.toThrow(error)
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('follows one public redirect and records the final URL', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(null, { status: 301, headers: { location: 'https://other.org/a#x' } }),
      )
      .mockResolvedValueOnce(new Response('Hello', { headers: { 'content-type': 'text/plain' } }))
    const result = await fetchPage('https://example.org/start')
    expect(result.finalUrl).toBe('https://other.org/a')
    expect(result.requestedUrl).toBe('https://example.org/start')
    expect(result.redirects).toBe(1)
    expect(result.text).toBe('Hello')
  })
  it('does not follow a fourth redirect', async () => {
    const hops = [
      'https://a.example.org/',
      'https://b.example.org/',
      'https://c.example.org/',
      'https://d.example.org/',
    ]
    let index = 0
    const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      const location = hops[index]
      index += 1
      return new Response(null, { status: 302, headers: location ? { location } : {} })
    })
    await expect(fetchPage('https://example.org/')).rejects.toThrow('too_many_redirects')
    expect(request).toHaveBeenCalledTimes(4)
    expect(request.mock.calls.map((call) => call[0])).not.toContain('https://d.example.org/')
  })
  it('rejects a redirect that names no location', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 302 }))
    await expect(fetchPage('https://example.org/')).rejects.toThrow('invalid_redirect')
  })
  it('returns normalized public links, without navigation or hidden ones', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        '<body><nav><a href="/menu">Menu</a></nav><p hidden><a href="/hidden">x</a></p><a href="/next#top">Next</a><a href="https://other.org/a">A</a><a href="https://127.0.0.1/">IP</a><a href="mailto:a@b.org">Mail</a><a href="/next">Again</a></body>',
        { headers: { 'content-type': 'text/html' } },
      ),
    )
    expect((await fetchPage('https://example.org/dir/')).links).toEqual([
      'https://example.org/next',
      'https://other.org/a',
    ])
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('See https://example.org/doc. Also (https://other.org/x)', {
        headers: { 'content-type': 'text/plain' },
      }),
    )
    expect((await fetchPage('https://example.org/')).links).toEqual([
      'https://example.org/doc',
      'https://other.org/x',
    ])
  })
  it('reads the text of a PDF', async () => {
    const request = vi.spyOn(globalThis, 'fetch')
    const headers = { 'content-type': 'application/pdf' }
    request.mockResolvedValueOnce(
      new Response(samplePdf(['First page', 'Second page']), { headers }),
    )
    expect(await fetchPage('https://example.org/paper.pdf')).toMatchObject({
      text: '[p. 1]\nFirst page\n\n[p. 2]\nSecond page\n\n',
      truncated: false,
    })
    request.mockResolvedValueOnce(
      new Response(samplePdf(['a'.repeat(900), 'b'.repeat(900)]), { headers }),
    )
    expect(await fetchPage('https://example.org/paper.pdf', 1000)).toMatchObject({
      truncated: true,
    })
    request.mockResolvedValueOnce(new Response('<html>', { headers }))
    await expect(fetchPage('https://example.org/paper.pdf')).rejects.toThrow('unreadable_pdf')
  })
  it('rejects loops, unsupported types and transfer overflow', async () => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 302, headers: { location: '/' } }))
    await expect(fetchPage('https://example.org/')).rejects.toThrow('redirect_loop')
    request.mockResolvedValue(
      new Response('{}', { headers: { 'content-type': 'application/json' } }),
    )
    await expect(fetchPage('https://example.org/')).rejects.toThrow('unsupported_content_type')
    request.mockResolvedValue(
      new Response('x'.repeat(2 * 1_024 * 1_024 + 1), {
        headers: { 'content-type': 'text/plain' },
      }),
    )
    await expect(fetchPage('https://example.org/')).rejects.toThrow('response_too_large')
  })
  it('distinguishes empty success and character truncation from transfer limits', async () => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('', { headers: { 'content-type': 'text/plain' } }))
    expect(await fetchPage('https://example.org/')).toMatchObject({ text: '', truncated: false })
    request.mockResolvedValue(
      new Response('x'.repeat(1_001), { headers: { 'content-type': 'text/plain' } }),
    )
    expect(await fetchPage('https://example.org/', 1_000)).toMatchObject({
      text: 'x'.repeat(1_000),
      truncated: true,
    })
  })
  it('preserves breaks between all six heading levels', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        '<body><h1>One</h1><h2>Two</h2><h3>Three</h3><h4>Four</h4><h5>Five</h5><h6>Six</h6></body>',
        { headers: { 'content-type': 'text/html' } },
      ),
    )
    expect((await fetchPage('https://example.org/')).text).toBe(
      'One\n\nTwo\n\nThree\n\nFour\n\nFive\n\nSix',
    )
  })
  it('breaks lines at void <br> elements', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<body><article><p>a<br>b<br/>c</p></article></body>', {
        headers: { 'content-type': 'text/html' },
      }),
    )
    expect((await fetchPage('https://example.org/')).text).toBe('a\nb\nc')
  })
  it('never sends after cancellation', async () => {
    const request = vi.spyOn(globalThis, 'fetch')
    await expect(fetchPage('https://example.org/', 1_000, AbortSignal.abort())).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
  })
})

it.each([
  [403, 'page_refused'],
  [429, 'page_refused'],
  [404, 'fetch_failed'],
  [500, 'fetch_failed'],
])('tells a site that refuses readers from a page that is missing (%i)', async (status, reason) => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status }))
  await expect(fetchPage('https://example.org/news')).rejects.toThrow(reason)
})

it('names itself, because sites such as Wikipedia refuse a client without a name', async () => {
  const fetched = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response('Hello', { headers: { 'content-type': 'text/plain' } }))
  await fetchPage('https://example.org/')
  const headers = new Headers(fetched.mock.calls[0]?.[1]?.headers)
  expect(headers.get('user-agent')).toMatch(/^kodama\//)
})
