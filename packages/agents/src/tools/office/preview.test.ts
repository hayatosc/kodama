import { env } from 'cloudflare:workers'
import { expect, it } from 'vite-plus/test'
import {
  sampleChartSlides,
  sampleDocument,
  sampleSlides,
  sampleWorkbook,
} from '../../testing/office.ts'
import { previewOffice } from './preview.ts'
import { createOfficeReader } from './read.ts'

const preview = (bytes: Uint8Array) =>
  previewOffice(bytes, createOfficeReader(env.CODE_LOADER, 'preview'))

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
    typeof block === 'string' ? 0 : block.length * Math.max(...block.map((row) => row.length)),
  )
  expect(drawn).toEqual([10_000, 10_000])
  expect(shown?.complete).toBe(false)
})
