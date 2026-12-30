import { expect, it } from 'vite-plus/test'
import { decodeDocument, extractHtml } from './extract.ts'

it.each([
  { charset: 'utf-8', bytes: [0xc3, 0xa9], text: 'é' },
  { charset: 'utf8', bytes: [0xc3, 0xa9], text: 'é' },
  { charset: 'utf-16le', bytes: [0xe9, 0], text: 'é' },
  { charset: 'utf-16be', bytes: [0, 0xe9], text: 'é' },
  { charset: 'windows-1252', bytes: [0x80], text: '€' },
  { charset: 'iso-8859-1', bytes: [0xe9], text: 'é' },
  { charset: 'shift_jis', bytes: [0x82, 0xa0], text: 'あ' },
  { charset: 'shift-jis', bytes: [0x82, 0xa0], text: 'あ' },
  { charset: 'sjis', bytes: [0x82, 0xa0], text: 'あ' },
  { charset: 'windows-31j', bytes: [0x82, 0xa0], text: 'あ' },
  { charset: 'euc-jp', bytes: [0xa4, 0xa2], text: 'あ' },
  { charset: 'iso-2022-jp', bytes: [0x1b, 0x24, 0x42, 0x24, 0x22, 0x1b, 0x28, 0x42], text: 'あ' },
  { charset: 'us-ascii', bytes: [0x41], text: 'A' },
])('decodes the supported label $charset on workerd', ({ charset, bytes, text }) => {
  expect(decodeDocument(new Uint8Array(bytes), `text/plain;charset=${charset}`, false)).toEqual({
    decoded: text,
    charset,
  })
})

it('prioritizes BOM over HTTP over initial meta and fails unsupported or malformed encodings', () => {
  expect(
    decodeDocument(new Uint8Array([0xff, 0xfe, 0x41, 0]), 'text/html;charset=shift_jis', true),
  ).toEqual({ decoded: 'A', charset: 'utf-16le' })
  const meta = new TextEncoder().encode('<meta charset="windows-1252"><body>text</body>')
  expect(decodeDocument(meta, 'text/html', true).charset).toBe('windows-1252')
  expect(decodeDocument(meta, 'text/html;charset=utf-8', true).charset).toBe('utf-8')
  expect(() => decodeDocument(meta, 'text/plain;charset=utf-32', false)).toThrow(
    'unsupported_charset',
  )
  expect(() => decodeDocument(new Uint8Array([0xc3]), 'text/plain', false)).toThrow(
    'invalid_encoding',
  )
  expect(() =>
    decodeDocument(new Uint8Array(800_000).fill(0x80), 'text/plain;charset=windows-1252', false),
  ).toThrow('response_too_large')
})

it('keeps a page readable around a few broken bytes but refuses one that is mostly unreadable', () => {
  const text = new TextEncoder().encode('本文です。'.repeat(100))
  const page = (broken: number) =>
    new Uint8Array([...text, ...Array.from({ length: broken }, () => 0xff)])
  expect(decodeDocument(page(1), 'text/html;charset=utf-8', true).decoded).toBe(
    `${'本文です。'.repeat(100)}\uFFFD`,
  )
  expect(() => decodeDocument(page(100), 'text/html;charset=utf-8', true)).toThrow(
    'invalid_encoding',
  )
})

it('prefers main then body, preserves blocks and distinguishes inert empty HTML', async () => {
  const signal = new AbortController().signal
  expect(
    (
      await extractHtml(
        '<body>Body<main><h1>Heading</h1><p>Paragraph</p><pre>Code</pre></main></body>',
        1000,
        signal,
      )
    ).text,
  ).toBe('Heading\nParagraph\nCode')
  expect(
    (
      await extractHtml(
        '<body>Body<script>attack</script><p aria-hidden="true">secret</p></body>',
        1000,
        signal,
      )
    ).text,
  ).toBe('Body')
  await expect(extractHtml('<body><script>attack</script></body>', 1000, signal)).rejects.toThrow(
    'empty_extraction',
  )
})

it('decodes character references in text and links', async () => {
  const result = await extractHtml(
    '<html><head><title>Q&amp;A</title></head><body><main><p>A &amp; B &lt;x&gt; &eacute;&#x1F600;</p><a href="/q?a=1&amp;b=2">l</a></main></body></html>',
    1_000,
    new AbortController().signal,
  )
  expect(result).toMatchObject({ title: 'Q&A', hrefs: ['/q?a=1&b=2'] })
  expect(result.text).toContain('A & B <x> é😀')
})

it('writes one line per table row, also without end tags', async () => {
  const signal = new AbortController().signal
  const read = async (html: string) => (await extractHtml(html, 5000, signal)).text
  expect(
    await read(`<main><p>Plans</p><table>
      <thead><tr><th>Plan</th> <th>Price</th></tr></thead>
      <tbody>
        <tr><td><div>Free</div></td><td></td><td><p>1</p> <p>seat</p></td></tr>
        <tr><td>Team &amp; Pro</td><td>¥1,200</td><td>5</td></tr>
      </tbody></table><p>After</p></main>`),
  ).toBe('Plans\nPlan | Price\nFree |  | 1 seat\nTeam & Pro | ¥1,200 | 5\n\nAfter')
  expect(await read('<body><table><tr><td>a<td>b<tr><td>c<td>d</table></body>')).toBe(
    'a | b\nc | d',
  )
})

it('keeps the paragraphs of a page laid out with tables', async () => {
  const long = 'A sentence of the article. '.repeat(20).trim()
  const { text } = await extractHtml(
    `<body><table><tr><td>Menu</td><td><p>${long}</p><p>Second <a>one</a> <a>two</a></p><table><tr><td>x</td><td>1</td></tr></table>Tail <b>end</b> <i>here</i></td></tr></table></body>`,
    5000,
    new AbortController().signal,
  )
  expect(text).toContain(`${long}\n`)
  expect(text).toContain('Second one two')
  expect(text).toContain('x | 1\n')
  expect(text).toContain('Tail end here')
})

it('leaves out the list of other languages but keeps its links', async () => {
  const page = await extractHtml(
    '<main><h1>東京タワー</h1><ul><li><a hreflang="en" href="/en">English</a></li><li><a hreflang="fr" href="/fr">Français</a></li></ul><div role="navigation">関連項目</div><p>高さは333メートル。</p></main>',
    1_000,
    AbortSignal.timeout(5_000),
  )
  expect(page.text).toBe('東京タワー\n\n高さは333メートル。')
  expect(page.hrefs).toEqual(['/en', '/fr'])
})
