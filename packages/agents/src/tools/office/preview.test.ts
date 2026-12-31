import { env } from 'cloudflare:workers'
import { expect, it } from 'vite-plus/test'
import {
  sampleChartSlides,
  sampleCommentedSlides,
  sampleCommentedWorkbook,
  sampleDocument,
  sampleNumberedDocument,
  sampleSlides,
  sampleWorkbook,
  zip,
} from '../../testing/office.ts'
import { previewOffice } from './preview.ts'
import { createOfficeReader } from './read.ts'

const preview = (bytes: Uint8Array) =>
  previewOffice(bytes, createOfficeReader(env.CODE_LOADER, 'preview', { formatted: true }))

it('separates the tables of a document from its text', async () => {
  const run = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`
  const row = (...cells: string[]) =>
    `<w:tr>${cells.map((cell) => `<w:tc>${run(cell)}</w:tc>`).join('')}</w:tr>`
  expect(
    await preview(
      sampleDocument(
        `${run('見積書')}<w:tbl>${row('項目', '金額')}${row('会場費', '320,000円')}</w:tbl>${run('以上')}`,
      ),
    ),
  ).toEqual({
    kind: 'document',
    complete: true,
    sections: [
      {
        blocks: [
          '見積書',
          [
            ['項目', '金額'],
            ['会場費', '320,000円'],
          ],
          '以上',
        ],
      },
    ],
  })
})

it('gives headings, lists and the numbers that Word adds', async () => {
  expect((await preview(sampleNumberedDocument()))?.sections[0]?.blocks).toEqual([
    { heading: 1, text: '業務委託契約書' },
    { heading: 2, text: '第1条 目的' },
    '前文',
    { label: '(ア)', depth: 1, text: '設計' },
    { label: '(イ)', depth: 1, text: '開発' },
    { heading: 2, text: '第2条 委託料' },
    { label: '(ア)', depth: 1, text: '月額' },
    { label: '•', depth: 0, text: '税別' },
    { label: '五', depth: 0, text: '別の番号' },
    [
      ['① 項目', '金額'],
      ['② 会場費', '10'],
    ],
  ])
})

it('separates comments and tracked changes from the text of a document', async () => {
  const run = (text: string, tag = 't') => `<w:r><w:${tag}>${text}</w:${tag}></w:r>`
  const { sections } = (await preview(
    zip({
      'word/document.xml': `<w:document><w:body><w:p>${run('支払は')}<w:commentRangeStart w:id="0"/><w:del w:author="佐伯">${run('月末', 'delText')}</w:del><w:ins w:author="佐伯">${run('10日')}</w:ins><w:commentRangeEnd w:id="0"/></w:p></w:body></w:document>`,
      'word/comments.xml': `<w:comments><w:comment w:id="0" w:author="三輪"><w:p w14:paraId="A">${run('早い: 確認')}</w:p></w:comment><w:comment w:id="1" w:author="本多"><w:p>${run('全体に')}</w:p><w:p>${run('よい')}</w:p></w:comment></w:comments>`,
      'word/commentsExtended.xml':
        '<w15:commentsEx><w15:commentEx w15:paraId="A" w15:done="1"/></w15:commentsEx>',
    }),
  )) ?? { sections: [] }
  expect(sections).toEqual([
    {
      blocks: ['支払は10日'],
      comments: [
        { author: '三輪', on: '10日', text: '早い: 確認', resolved: true },
        { author: '本多', text: '全体に よい', resolved: false },
      ],
      changes: [
        { author: '佐伯', kind: 'deleted', text: '月末' },
        { author: '佐伯', kind: 'inserted', text: '10日' },
      ],
    },
  ])
})

it('gives the comments of sheets and slides, with their replies', async () => {
  const [sheet] = (await preview(sampleCommentedWorkbook()))?.sections ?? []
  expect(sheet).toMatchObject({
    rows: [['1'], ['2']],
    comments: [
      { author: '三輪', on: 'A2', text: '単価は合っていますか', resolved: true },
      { author: '本多', on: 'A2', text: '直しました', resolved: true },
      { author: '佐伯', on: 'A1', text: '税抜: 要確認', resolved: false },
    ],
  })
  expect((await preview(sampleCommentedSlides()))?.sections).toMatchObject([
    { blocks: ['日程'], comments: [{ author: '佐伯', text: '13日で確定', resolved: false }] },
    {
      blocks: ['費用'],
      comments: [
        { author: '三輪', text: '税込に', resolved: true },
        { author: '本多', text: '直しました', resolved: true },
      ],
    },
  ])
})

it('lists the sheets of a workbook, stopping after the rows a preview shows', async () => {
  const rows = Array.from(
    { length: 201 },
    (_, i) => `<row r="${i + 1}"><c r="B${i + 1}"><v>${i}</v></c></row>`,
  ).join('')
  const shown = await preview(sampleWorkbook(rows, '', ''))
  expect(shown).toMatchObject({
    kind: 'workbook',
    complete: false,
    sections: [
      { title: '売上', hidden: false },
      { title: '控え', hidden: true },
    ],
  })
  expect(shown?.sections[0]?.rows).toHaveLength(200)
  expect(shown?.sections[0]?.rows?.[3]).toEqual(['', '3'])
})

it.each([
  ['#,##0', 1234567.5, '1,234,568'],
  ['"¥"#,##0;[Red]"¥"-#,##0', -1500, '¥-1,500'],
  ['[$¥-411]#,##0.00', 1234.5, '¥1,234.50'],
  ['#,##0"円"', -980, '-980円'],
  ['_ * #,##0_ ;_ * -#,##0_ ;_ * "-"_ ;_ @_ ', 0, '-'],
  ['0.0%', 0.1234, '12.3%'],
  ['0.00', 1.005, '1.01'],
  ['0.0##', 2.5, '2.5'],
  ['0', -0.2, '0'],
  ['#,##0,"千円"', 1234567, '1,235千円'],
  ['000\\-0000', 600001, '060-0001'],
  ['0.00E+00', 12345, '1.23E+04'],
  ['# ?/?', 0.5, '0.5'],
  ['[>=100]"多い";0', 3, '3'],
  ['General', 0.1 + 0.2, '0.3'],
  ['General"個"', 12, '12個'],
  ['[h]:mm', 26.5 / 24, '26:30'],
])('shows a number as the format %s does: %d as %s', async (code, value, shown) => {
  const file = sampleWorkbook(
    `<row r="3"><c r="B3" s="1"><v>${value}</v></c></row>`,
    '',
    `<numFmts><numFmt numFmtId="164" formatCode="${code.replaceAll('"', '&quot;')}"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs>`,
  )
  expect((await preview(file))?.sections[0]).toMatchObject({ rows: [['', shown]], rowNumbers: [3] })
})

it('separates slides from their notes', async () => {
  expect(await preview(sampleSlides())).toEqual({
    kind: 'slides',
    complete: true,
    sections: [
      { title: '1', hidden: false, blocks: ['First & best'], notes: 'Say hello' },
      { title: '2', hidden: true, blocks: ['Second'] },
    ],
  })
})

it('shows the numbers of a chart as a table', async () => {
  expect((await preview(sampleChartSlides()))?.sections[0]?.blocks).toEqual([
    '見込み\n来場者',
    [
      ['', '大人', '子ども'],
      ['2023-03-15', '120', '40'],
      ['2023-03-16', '310', '95'],
    ],
    '受付から案内へ',
  ])
})

it('has nothing to show for a damaged file or another format', async () => {
  expect(await preview(sampleSlides().slice(0, 200))).toBeNull()
  expect(await preview(new TextEncoder().encode('plain'))).toBeNull()
})

it('limits the cells drawn for the tables of a document, however wide one row is', async () => {
  const cell = '<w:tc><w:p><w:r><w:t>x</w:t></w:r></w:p></w:tc>'
  const wide = `<w:tr>${cell.repeat(400)}</w:tr>`
  const table = `<w:tbl>${wide}${`<w:tr>${cell.repeat(2)}</w:tr>`.repeat(300)}</w:tbl><w:p/>`
  const shown = await preview(sampleDocument(table.repeat(4)))
  const drawn = (shown?.sections[0]?.blocks ?? []).map((block) =>
    Array.isArray(block) ? block.length * Math.max(...block.map((row) => row.length)) : 0,
  )
  expect(drawn).toEqual([10_000, 10_000])
  expect(shown?.complete).toBe(false)
})
