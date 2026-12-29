import { inflateRawSync } from 'node:zlib'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vite-plus/test'
import { sampleDocument, sampleWorkbook } from '../../testing/office.ts'
import { previewOffice } from '../office/preview.ts'
import { createOfficeReader } from '../office/read.ts'
import { createCodeExecutor } from './execute.ts'
import type { ArtifactUpload } from '../../contracts.ts'

const read = createOfficeReader(env.CODE_LOADER, 'reader')
const textOf = async (bytes: Uint8Array) => (await read(bytes, Number.MAX_SAFE_INTEGER)).text

const withCharts = (
  add: 'addExcelCharts' | 'addWordCharts',
  bytes: Uint8Array<ArrayBuffer>,
  charts: unknown[],
  options: { replace?: boolean; remove?: string[] } = {},
) =>
  runOn(
    bytes,
    `import { ${add} } from 'office-charts'
      export default async (charts, [file]) => ({
        files: [{ filename: 'out.xlsx', mediaType: 'application/octet-stream', bytes: await ${add}(file.bytes, charts, ${JSON.stringify(options)}) }],
      })`,
    charts,
  )

async function runOn(
  bytes: Uint8Array<ArrayBuffer>,
  code: string,
  input: unknown = [],
): Promise<Uint8Array> {
  const made: ArtifactUpload[] = []
  const execute = createCodeExecutor(env.CODE_LOADER, crypto.randomUUID(), {
    read: async () => ({ filename: 'in.xlsx', mediaType: 'application/octet-stream', bytes }),
    text: async () => undefined,
    check: async () => undefined,
    write: async (file) => {
      made.push(file)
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
    {
      code,
      input,
      files: ['in'],
    },
    async () => undefined,
    undefined,
    () => undefined,
  )
  const [file] = made
  if (!file) throw new Error('No file was made')
  return file.bytes
}

const workbook = () =>
  sampleWorkbook(
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
      '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>355930</v></c></row>' +
      '<row r="3"><c r="A3" t="str"><v>R&amp;D</v></c><c r="B3"><v>0.5</v></c></row>' +
      '<row r="4"><c r="A4" t="s"><v>2</v></c><c r="B4"><f>SUM(B2:B3)</f></c></row>',
    '<si><t>担当</t></si><si><t>金額</t></si><si><t>佐伯</t></si>',
  )

it('adds charts to a sheet that read its cells', async () => {
  const chart = {
    sheet: '売上',
    title: '担当別 <合計>',
    labels: 'A2:A4',
    series: [{ name: '金額', values: 'B2:B4' }],
  }
  const file = await withCharts('addExcelCharts', workbook(), [
    chart,
    { ...chart, type: 'pie', title: '割合', labels: 'A2:A3', series: [{ values: 'B2:B3' }] },
  ])
  const text = await textOf(file)
  expect(text).toContain('[Sheet "売上", charts: "担当別 <合計>", "割合"; each line')
  expect(text.match(/355930/g)).toHaveLength(1)
  expect((await previewOffice(file, read))?.sections[0]).toMatchObject({
    title: '売上',
    charts: ['担当別 <合計>', '割合'],
  })
})

function partOf(file: Uint8Array, name: string): string {
  const packed = Buffer.from(file)
  const central = packed.lastIndexOf(name)
  const header = packed.readUInt32LE(central - 4)
  const start = header + 30 + packed.readUInt16LE(header + 26) + packed.readUInt16LE(header + 28)
  return inflateRawSync(packed.subarray(start)).toString()
}

it('prints a sheet and its charts on the width of one page', async () => {
  const chart = { sheet: '売上', labels: 'A2:A3', series: [{ values: 'B2:B3' }] }
  const xml = partOf(
    await withCharts('addExcelCharts', workbook(), [chart]),
    'xl/worksheets/sheet1.xml',
  )
  expect(xml).toMatch(/<worksheet[^>]*><sheetPr><pageSetUpPr fitToPage="1"\/><\/sheetPr>/)
  expect(xml).toMatch(/<\/sheetData><pageSetup [^>]*fitToWidth="1" fitToHeight="0"\/><drawing /)
})

it('adds to the charts of a workbook, or replaces them when asked', async () => {
  const named = (title: string) => [
    { sheet: '売上', title, labels: 'A2:A3', series: [{ values: 'B2:B3' }] },
  ]
  const first = new Uint8Array(await withCharts('addExcelCharts', workbook(), named('前')))
  expect(await textOf(await withCharts('addExcelCharts', first, named('後')))).toContain(
    'charts: "前", "後";',
  )
  expect(
    await textOf(await withCharts('addExcelCharts', first, named('後'), { replace: true })),
  ).toContain('charts: "後";')
})

const bar = { sheet: '売上', title: '棒', labels: 'A2:A3', series: [{ values: 'B2:B3' }] }
it('refuses a workbook that lost its charts, and brings them over when asked', async () => {
  const first = new Uint8Array(await withCharts('addExcelCharts', workbook(), [bar]))
  const written = (bytes: string) => `import { addExcelCharts } from 'office-charts'
    export default async (plain, [file]) => {
      const written = new Uint8Array(plain)
      return { files: [{ filename: 'out.xlsx', mediaType: 'application/octet-stream', bytes: ${bytes} }] }
    }`
  const plain = Array.from(workbook())
  await expect(runOn(first, written('written'), plain)).rejects.toThrow(
    'The charts or images of sheet 売上 in in.xlsx are missing from out.xlsx',
  )
  const more = `[{ sheet: '売上', title: '追加', labels: 'A2:A3', series: [{ values: 'B2:B3' }] }]`
  const kept = await runOn(
    first,
    written(`await addExcelCharts(written, ${more}, { keep: file.bytes })`),
    plain,
  )
  expect(await textOf(kept)).toContain('[Sheet "売上", charts: "棒", "追加";')
})

it('removes the charts of a sheet only when told to', async () => {
  const first = new Uint8Array(await withCharts('addExcelCharts', workbook(), [bar]))
  const cleared = await withCharts('addExcelCharts', first, [], { remove: ['売上'] })
  expect(await textOf(cleared)).not.toContain('charts:')
})

it.each([
  [{ sheet: '粗利' }, 'No sheet named 粗利: 売上, 控え'],
  [{ series: [{ values: 'A2:A4' }] }, 'Cell A2 of sheet 売上 has no number'],
  [{ series: [{ values: 'B2:B3' }] }, 'must have the same number of cells'],
  [{ type: 'donut' }, 'Chart type must be one of column, bar, line, pie'],
])('refuses an Excel chart that would be wrong: %o', async (change, reason) => {
  const chart = { sheet: '売上', labels: 'A2:A4', series: [{ values: 'B2:B4' }], ...change }
  await expect(withCharts('addExcelCharts', workbook(), [chart])).rejects.toThrow(reason)
})

it('puts a chart in the place of its placeholder in a Word file', async () => {
  const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`
  const document = () =>
    sampleDocument(`${paragraph('集計')}${paragraph('{{chart1}}')}${paragraph('以上')}`)
  const chart = {
    placeholder: '{{chart1}}',
    type: 'bar',
    title: '費目別',
    labels: ['備品', '飲食'],
    series: [
      { name: '今月', values: [259362, 344277] },
      { name: '先月', values: [1, 2] },
    ],
  }
  const text = await textOf(await withCharts('addWordCharts', document(), [chart]))
  expect(text).toContain('[Chart] 費目別\n\t今月\t先月\n備品\t259362\t1\n飲食\t344277\t2\n')
  expect(text).not.toContain('{{chart1}}')
  await expect(
    withCharts('addWordCharts', document(), [{ ...chart, placeholder: '{{chart2}}' }]),
  ).rejects.toThrow('No paragraph with only the text {{chart2}}')
})

it('offers the built-in functions to a program that forgot to import them', async () => {
  const run = async (code: string) => {
    const chunks: Uint8Array<ArrayBuffer>[] = []
    await createCodeExecutor(env.CODE_LOADER, crypto.randomUUID())(
      { code },
      async () => undefined,
      undefined,
      (chunk) => chunks.push(new Uint8Array(chunk)),
    )
    return new Blob(chunks).text()
  }
  await expect(run('export default () => addExcelCharts(new Uint8Array(1), [])')).rejects.toThrow(
    'need the bytes of an .xlsx or .docx file',
  )
  expect(await run('const addWordCharts = () => "own"; export default () => addWordCharts()')).toBe(
    '"own"',
  )
})

it('asks for a file instead of returning its bytes as numbers', async () => {
  const execute = createCodeExecutor(env.CODE_LOADER, crypto.randomUUID())
  await expect(
    execute(
      { code: 'export default () => new Uint8Array(9)' },
      async () => undefined,
      undefined,
      () => undefined,
    ),
  ).rejects.toThrow('Return a file as { files:')
})

it('refuses the chart notation that the xlsx package silently leaves out', async () => {
  const execute = createCodeExecutor(env.CODE_LOADER, crypto.randomUUID())
  await expect(
    execute(
      { code: `export default () => ({ '!charts': [] })` },
      async () => undefined,
      undefined,
      () => undefined,
    ),
  ).rejects.toThrow('code_chart_ignored')
})
