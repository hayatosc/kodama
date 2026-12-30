import { inflateRawSync } from 'node:zlib'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vite-plus/test'
import { sampleCommentedWorkbook, sampleWorkbook } from '../../testing/office.ts'
import { createOfficeReader } from '../office/read.ts'
import { createCodeExecutor } from './execute.ts'
import { evaluate, inserted, moveFormula, shiftFormula } from './excel-formulas.js'

const read = createOfficeReader(env.CODE_LOADER, 'reader')

async function run(code: string, input: unknown, bytes?: Uint8Array): Promise<Uint8Array> {
  const made: Uint8Array[] = []
  const execute = createCodeExecutor(env.CODE_LOADER, crypto.randomUUID(), {
    read: async () => ({
      filename: 'in.xlsx',
      mediaType: 'application/octet-stream',
      bytes: bytes ?? new Uint8Array(),
    }),
    text: async () => undefined,
    check: async () => undefined,
    write: async (file) => {
      made.push(file.bytes)
      return {
        artifactId: 'made',
        filename: file.filename,
        mediaType: file.mediaType,
        size: file.bytes.byteLength,
        createdAt: 1,
        expiresAt: 2,
      }
    },
    remove: async () => undefined,
  })
  await execute(
    { code, input, files: bytes ? ['in'] : [] },
    async () => undefined,
    undefined,
    () => undefined,
  )
  const [file] = made
  if (!file) throw new Error('No file was made')
  return file
}

const change = (changes: unknown[], bytes?: Uint8Array) =>
  run(
    `export default async (changes, [file]) => ({
      files: [{ filename: 'out.xlsx', mediaType: 'application/octet-stream', bytes: await writeExcel(file?.bytes ?? null, changes) }],
    })`,
    changes,
    bytes,
  )
const textOf = async (bytes: Uint8Array) => (await read(bytes, Number.MAX_SAFE_INTEGER)).text

function partOf(file: Uint8Array, name: string): string {
  const packed = Buffer.from(file)
  const header = packed.readUInt32LE(packed.lastIndexOf(name) - 4)
  const start = header + 30 + packed.readUInt16LE(header + 26) + packed.readUInt16LE(header + 28)
  return inflateRawSync(packed.subarray(start)).toString()
}

const costs = () =>
  change([
    {
      sheet: '経費',
      rows: [
        ['担当', '金額', '税込'],
        ['佐伯', 100, '=B2*1.1'],
        ['小暮', 200, '=B3*1.1'],
        ['合計', '=SUM(B2:B3)', '=SUM(C2:C3)'],
      ],
      format: { 'A4:C4': { bold: true, border: true }, 'B2:C4': { numberFormat: '#,##0' } },
    },
    { sheet: '控え', rows: [['合計'], ['=経費!B4']] },
  ])

it('makes a workbook with a styled header and calculated formulas', async () => {
  const file = await costs()
  const text = await textOf(file)
  expect(text).toContain('合計\t300\t330')
  const sheet = partOf(file, 'xl/worksheets/sheet1.xml')
  expect(sheet).toContain('state="frozen"')
  expect(partOf(file, 'xl/styles.xml')).toContain('DCE6F1')
})

it('adds a row above the total and takes it into the formulas', async () => {
  const added = await change([{ sheet: '経費', addRows: [['三輪', 50]], after: 3 }], await costs())
  const sheet = partOf(added, 'xl/worksheets/sheet1.xml')
  expect(sheet).toContain('<f>B4*1.1</f><v>55</v>')
  expect(sheet).toContain('<f>SUM(B2:B4)</f><v>350</v>')
  expect(partOf(added, 'xl/worksheets/sheet2.xml')).toContain('<f>経費!B5</f><v>350</v>')
})

it('keeps the formats, cells and formulas that a change does not name', async () => {
  const before = await costs()
  const after = await change(
    [
      { sheet: '経費', addColumns: [['備考', '', '済']], afterColumn: 'A' },
      { sheet: '控え', renameTo: '写し' },
    ],
    before,
  )
  const text = await textOf(after)
  expect(text).toContain('担当\t備考\t金額\t税込')
  expect(text).toContain('[Sheet "写し"')
  const sheet = partOf(after, 'xl/worksheets/sheet1.xml')
  expect(sheet).toContain('<f>SUM(C2:C3)</f><v>300</v>')
  expect(sheet).toContain('state="frozen"')
})

it('keeps the shared text of a workbook made elsewhere and reads dates', async () => {
  const bytes = sampleWorkbook(
    '<row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c></row>',
    '<si><t>担当</t></si><si><t>佐伯</t></si>',
    '<fonts><font/></fonts><fills><fill/></fills><borders><border/></borders><cellXfs><xf numFmtId="0"/></cellXfs>',
  )
  const text = await textOf(await change([{ sheet: '売上', set: { B2: '2026-10-01' } }], bytes))
  expect(text).toContain('佐伯\t2026-10-01')
})

it('keeps comments on their cells when rows move or go', async () => {
  const added = await change(
    [{ sheet: '売上', addRows: [[9]], after: 1 }],
    sampleCommentedWorkbook(),
  )
  expect(await textOf(added)).toMatch(/三輪 on "A3"[^]*本多 on "A3"[^]*佐伯 on "A1"/)
  expect(partOf(added, 'xl/drawings/commentsDrawing1.vml').match(/:Row>\d/g)).toEqual([
    ':Row>0',
    ':Row>2',
  ])
  const less = await change([{ sheet: '売上', deleteRows: [2] }], sampleCommentedWorkbook())
  expect(await textOf(less)).not.toMatch(/三輪|本多/)
})

it('adds and deletes comments', async () => {
  const added = await change(
    [{ sheet: '売上', comments: { B1: '根拠は?' } }],
    sampleCommentedWorkbook(),
  )
  expect(await textOf(added)).toContain('Kodama on "B1": 根拠は?')
  const boxes = (file: Uint8Array) => partOf(file, 'xl/drawings/commentsDrawing1.vml')
  expect(boxes(added)).toContain('<x:Row>0</x:Row><x:Column>1</x:Column>')
  const fewer = await change([{ sheet: '売上', deleteComments: ['A2', 'B1'] }], added)
  expect(await textOf(fewer)).not.toMatch(/三輪|本多|Kodama/)
  expect(await textOf(fewer)).toContain('佐伯 on "A1"')
  expect(boxes(fewer).match(/:Row>\d/g)).toEqual([':Row>0'])
  const none = await change([{ sheet: '売上', deleteComments: true }], added)
  expect(await textOf(none)).not.toContain('[Comments]')
  expect(partOf(none, 'xl/worksheets/sheet1.xml')).not.toContain('legacyDrawing')
  await expect(
    change([{ sheet: '売上', deleteComments: ['C9'] }], sampleCommentedWorkbook()),
  ).rejects.toThrow('These cells have one: A1, A2')
})

it('formats a range without an end down to the last row', async () => {
  const file = await change([
    { sheet: '一覧', rows: [['金額'], [1], [2]], format: { 'A2:A': '0.0' } },
  ])
  const sheet = partOf(file, 'xl/worksheets/sheet1.xml')
  const styles = [...sheet.matchAll(/<c r="A(\d)" s="(\d+)"/g)].map(([, , style]) => style)
  expect(styles).toHaveLength(3)
  expect(styles[1]).toBe(styles[2])
  expect(styles[1]).not.toBe(styles[0])
  expect(sheet).toContain('fitToWidth="1"')
})

it('formats and deletes the rows that meet a condition, but not their total', async () => {
  const fills = (file: Uint8Array) => {
    const xfs = [...partOf(file, 'xl/styles.xml').matchAll(/<xf [^>]*fillId="(\d+)"/g)]
    return [...partOf(file, 'xl/worksheets/sheet1.xml').matchAll(/<c r="A(\d)" s="(\d+)"/g)].map(
      ([, , style]) => Number(xfs[Number(style) + 1]?.[1]),
    )
  }
  const file = await change(
    [{ sheet: '経費', formatRows: [{ where: { B: '>150' }, format: { fill: 'FFFF00' } }] }],
    await costs(),
  )
  const [, first, second, total] = fills(file)
  expect(second).not.toBe(first)
  expect(total).toBe(first)
  const text = await textOf(await change([{ sheet: '経費', deleteRows: { A: '小暮' } }], file))
  expect(text).not.toContain('小暮')
  expect(text).toContain('合計\t100\t110')
})

it('keeps text readable when only the fill of a cell changes', async () => {
  const styles = async (fill: string) =>
    partOf(
      await change([{ sheet: '控え', format: { A2: { fill } } }], await costs()),
      'xl/styles.xml',
    )
  expect(await styles('1F4E79')).toContain('<color rgb="FFFFFFFF"/>')
  expect(await styles('FFFF00')).not.toContain('<color rgb="FFFFFFFF"/>')
})

it('refuses a workbook that lost its looks', async () => {
  const bytes = await costs()
  await expect(
    run(
      `import { writeExcel } from 'excel'
        export default async (_, [file]) => {
          const plain = await writeExcel(null, [{ sheet: '経費', rows: [['担当']], headerRow: 0 }])
          return { files: [{ filename: 'out.xlsx', mediaType: 'application/octet-stream', bytes: plain }] }
        }`,
      null,
      bytes,
    ),
  ).rejects.toThrow('lost these parts of in.xlsx: colors, fonts and borders, frozen rows')
})

it.each([
  [{ sheet: '粗利', set: { A1: 1 } }, 'No sheet named 粗利: 経費, 控え'],
  [{ sheet: '経費', rows: [['x']] }, 'There is already a sheet named 経費'],
  [{ sheet: '経費', deleteRows: [2], addRows: [[1]] }, 'in a change of its own'],
  [{ sheet: '経費', addColumns: [['備考']], afterColumn: 'D' }, 'the last column of 経費 is C'],
  [{ sheet: '経費', addRows: [['三輪']], after: 9 }, 'the last row of 経費 is 4'],
  [{ sheet: '経費', deleteRows: { A: '本多' } }, 'No row of 経費 has {"A":"本多"}'],
  [
    { sheet: '経費', addRows: [['三輪', 50]], after: 3, set: { B4: '=SUM(B2:B4)' } },
    'set would overwrite 50 in B4',
  ],
  [{ sheet: '経費', set: { B3: '=SUM(B2:B3)' } }, 'written to B3 depends on its own cell'],
  [{ sheet: '経費', color: 'red' }, 'No change named color'],
  [{ sheet: '経費', format: { A1: { fill: 'red' } } }, 'Write a color as 1F4E79, not red'],
])('refuses a change that would be wrong: %o', async (wrong, reason) => {
  await expect(change([wrong], await costs())).rejects.toThrow(reason)
})

const table = [
  ['佐伯', 100],
  ['小暮', 250.5],
  ['佐伯', 50],
]
const sheet = () => ({
  lastRow: 3,
  lastColumn: 2,
  value: (row: number, column: number) => table[row - 1]?.[column - 1],
})

it.each([
  ['SUM(B1:B3)', 400.5],
  ['ROUND(B2/3,2)', 83.5],
  ['1.1*1.1', 1.21],
  ['SUMIF(A:A,"佐伯",B:B)', 150],
  ['COUNTIF(B1:B3,">=100")', 2],
  ['IF(B1>50,"高","低")', '高'],
  ['IFERROR(B1/B9,"-")', '-'],
  ['IF(B9=0,0,B1/B9)', 0],
  ['B1/B9', undefined],
  ['VLOOKUP(A1,A:B,2)', undefined],
])('calculates %s', (formula, value) => {
  expect(evaluate(formula, '経費', sheet)).toBe(value)
})

it('moves references, but not text and function names that look like them', () => {
  const move = inserted('row', 4, 1)
  expect(moveFormula(`SUM(D2:D4)+D5+'控え'!A5&"D9"+LOG10(D7)`, '経費', '経費', move)).toBe(
    `SUM(D2:D5)+D6+'控え'!A5&"D9"+LOG10(D8)`,
  )
  expect(shiftFormula('$A$1+A4*B$2', 1, 0)).toBe('$A$1+A5*B$2')
})
