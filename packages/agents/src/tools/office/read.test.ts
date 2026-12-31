import { env } from 'cloudflare:workers'
import { expect, it } from 'vite-plus/test'
import {
  sampleChartDocument,
  sampleChartSlides,
  sampleDocument,
  sampleNumberedDocument,
  sampleSlides,
  sampleWorkbook,
  zip,
} from '../../testing/office.ts'
import { createOfficeReader } from './read.ts'

const read = createOfficeReader(env.CODE_LOADER, 'reader')
const textOf = async (bytes: Uint8Array) => (await read(bytes, Number.MAX_SAFE_INTEGER)).text

it('reads the paragraphs and tables of a document, telling deleted text apart', async () => {
  const run = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`
  expect(
    await textOf(
      sampleDocument(
        `${run('会場は川辺ホール。')}<w:p><w:r><w:t>A</w:t><w:tab/><w:t>B &lt;1&gt;</w:t></w:r><w:del w:author="佐伯"><w:r><w:delText>gone</w:delText></w:r></w:del></w:p>` +
          `<w:tbl><w:tr><w:tc>${run('項目')}</w:tc><w:tc>${run('金額')}</w:tc></w:tr><w:tr><w:tc>${run('会場費')}</w:tc><w:tc>${run('320,000円')}</w:tc></w:tr></w:tbl>` +
          `<mc:AlternateContent><mc:Choice>${run('Box')}</mc:Choice><mc:Fallback>${run('Box')}</mc:Fallback></mc:AlternateContent>`,
      ),
    ),
  ).toBe(
    '会場は川辺ホール。\nA\tB <1>\n項目\t金額\n会場費\t320,000円\nBox\n\n[Tracked changes]\n佐伯 deleted "gone"\n',
  )
})

it('tells the numbers that Word adds apart from the text', async () => {
  const [title, note, first, , item] = (await textOf(sampleNumberedDocument())).split('\n')
  expect(note).toContain('not part of the text')
  expect([title, first, item]).toEqual(['業務委託契約書', '⟨第1条⟩ 目的', '⟨(ア)⟩ 設計'])
})

it('reads sheets by name with dates, gaps, and formulas, but without furigana', async () => {
  const text = await textOf(
    sampleWorkbook(
      '<row r="2"><c r="A2" t="s"><v>0</v></c><c r="C2" s="1"><v>45000</v></c><c r="D2" s="2"><v>45000.5</v></c><c r="E2" s="3"><v>1.5</v></c><c r="F2" s="4"><v>1234.5</v></c></row>' +
        '<row r="4"><c r="A4" t="inlineStr"><is><t>計</t></is></c><c r="B4"><f>SUM(B1:B3)</f><v>12</v></c><c r="C4"><f>B4*2</f></c><c r="D4" t="b"><v>1</v></c><c r="E4" s="1"/></row>',
      '<si><r><t>青</t></r><r><t>木</t></r><rPh sb="0" eb="1"><t>アオキ</t></rPh></si>',
      '<numFmts><numFmt numFmtId="164" formatCode="yyyy&quot;年&quot;m&quot;月&quot;"/><numFmt numFmtId="165" formatCode="[h]:mm"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="3"/></cellXfs>',
    ),
  )
  const [title, first, second, , hidden, last] = text.split('\n')
  expect(title).toContain('[Sheet "売上";')
  expect(title).toContain('its cells from column A to F]')
  expect(first).toBe('2\t青木\t\t2023-03-15\t2023-03-15 12:00\t36:00\t1234.5')
  expect(second).toBe('4\t計\t12\t=B4*2\tTRUE')
  expect(hidden).toContain('[Sheet "控え", hidden;')
  expect(last).toBe('1\t9')
})

it('reads slides in the order they are shown, with their notes', async () => {
  expect(await textOf(sampleSlides())).toBe(
    '[Slide 1]\nFirst & best\n[Notes]\nSay hello\n1\n\n[Slide 2, hidden]\nSecond\n\n',
  )
})

it('reads the numbers behind a chart and the text of a diagram', async () => {
  expect(await textOf(sampleChartSlides())).toBe(
    '[Slide 1]\n見込み\n[Chart] 来場者\n\t大人\t子ども\n2023-03-15\t120\t40\n2023-03-16\t310\t95\n受付から案内へ\n\n',
  )
  expect(await textOf(sampleChartDocument())).toBe(
    '報告\n[Chart] 来場者\n\t大人\t子ども\n2023-03-15\t120\t40\n2023-03-16\t310\t95\n',
  )
})

it('stops once it has enough text', async () => {
  const lines = '<w:p><w:r><w:t>line</w:t></w:r></w:p>'.repeat(100)
  const { text, complete } = await read(sampleDocument(lines), 20)
  expect(complete).toBe(false)
  expect(text.length).toBeLessThan(40)
})

it('tells other archives, damaged files, and files that are too large apart', async () => {
  expect((await read(zip({ 'a.txt': 'a' }), 100)).kind).toBeUndefined()
  await expect(read(sampleSlides().slice(0, 200), 100)).rejects.toThrow('unreadable')
  await expect(
    read(sampleDocument(`<w:p>${' '.repeat(50 * 1024 * 1024)}</w:p>`), 100),
  ).rejects.toThrow('timeout')
})

it('keeps to the limit inside one long line, at a character boundary', async () => {
  const long = sampleDocument(`<w:p><w:r><w:t>${'あ'.repeat(1_000)}</w:t></w:r></w:p>`)
  expect(await read(long, 100)).toMatchObject({ text: 'あ'.repeat(33), complete: false })
})
