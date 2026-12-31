import { inflateRawSync } from 'node:zlib'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vite-plus/test'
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

const sales = () =>
  change([
    {
      sheet: '売上',
      headerRow: 2,
      rows: [
        ['7月の売上'],
        ['担当', '商品', '数量', '状態'],
        ['佐伯', 'ペン', 3, '済'],
        ['三輪', '手帳', 2, '未'],
        ['本多', 'ペン', 9, '未'],
        ['合計', null, '=SUM(C3:C5)'],
      ],
      comments: { A4: '確認' },
    },
    {
      sheet: '単価',
      rows: [
        ['商品', '単価'],
        ['ペン', 100],
        ['手帳', 900],
      ],
    },
  ])

it('continues a formula down the table, and sorts whole rows by its result', async () => {
  const priced = await change(
    [
      {
        sheet: '売上',
        addColumns: [[null, '金額', '=C3*VLOOKUP(B3,単価!A:B,2,FALSE)']],
        afterColumn: 'C',
      },
      { sheet: '売上', rules: [{ where: { 状態: '未' }, format: { bold: true } }] },
      { sheet: '売上', sort: { by: '金額', descending: true } },
    ],
    await sales(),
  )
  expect(partOf(priced, 'xl/worksheets/sheet1.xml')).toContain('<formula>$E3=&quot;未&quot;')
  const text = await textOf(priced)
  expect(text).toContain(
    '2\t担当\t商品\t数量\t金額\t状態\n3\t三輪\t手帳\t2\t1800\t未\n4\t本多\tペン\t9\t900\t未\n5\t佐伯\tペン\t3\t300\t済\n6\t合計\t\t14\n',
  )
  expect(text).toContain('Kodama on "A3": 確認')
  expect(partOf(priced, 'xl/worksheets/sheet1.xml')).toContain(
    '<f>C3*VLOOKUP(B3,単価!A:B,2,FALSE)</f><v>1800</v>',
  )
})

it('adds dropdowns and rules that follow the values', async () => {
  const file = await change(
    [
      {
        sheet: '売上',
        dropdowns: { 'D3:D5': ['済', '未'] },
        rules: [{ where: { 状態: '未', C: '>=2' }, format: { fill: 'FFC7CE' } }],
      },
    ],
    await sales(),
  )
  const sheet = partOf(file, 'xl/worksheets/sheet1.xml')
  expect(sheet).toMatch(
    /<conditionalFormatting sqref="A3:D5">.*dxfId="0".*AND\(\$D3=&quot;未&quot;,AND\(ISNUMBER\(\$C3\),\$C3&gt;=2\)\).*<dataValidations><dataValidation type="list".*sqref="D3:D5"><formula1>&quot;済,未&quot;/,
  )
  expect(partOf(file, 'xl/styles.xml')).toContain('<dxfs count="1"><dxf><fill>')
})

const receiptOf = async (changes: unknown[]) => {
  const execute = createCodeExecutor(env.CODE_LOADER, 'excel-receipts', {
    read: async () => Promise.reject(new Error('none')),
    text: async () => undefined,
    check: async () => undefined,
    write: async (file) => ({
      artifactId: 'made',
      filename: file.filename,
      mediaType: file.mediaType,
      size: file.bytes.byteLength,
      createdAt: 1,
      expiresAt: 2,
    }),
    remove: async () => undefined,
  })
  const receipt = await execute(
    {
      code: `import { writeExcel } from 'excel'
        export default async (changes) => ({ files: [{ filename: 'a.xlsx', mediaType: 'application/octet-stream',
          bytes: await writeExcel(null, changes) }] })`,
      input: changes,
    },
    async () => undefined,
    undefined,
    () => undefined,
  )
  return receipt?.text
}

it('tells the totals it calculated, also for a file made without input', async () => {
  const rows = [
    ['品', '額'],
    ['茶', 10800],
    ['器', 117600],
    ['小計', '=SUM(B2:B3)'],
  ]
  expect(await receiptOf([{ sheet: '店', rows }])).toContain(
    '{"total":"店 row 4","cells":{"A":"小計","B":128400}}',
  )
})

it('tells what a change replaced, between the rows around it', async () => {
  const rows = [
    ['日付', '勤務者'],
    ['2027-01-26', '佐藤'],
    ['2027-01-27', '田中'],
    ['2027-01-28', '鈴木'],
  ]
  const text = await receiptOf([
    { sheet: '勤務', rows },
    { sheet: '勤務', set: { B3: '佐藤', B4: '鈴木', C2: '有休' } },
  ])
  expect(text).toContain(
    '{"replaced":{"B3":"田中"},"rowsNow":{"2":["2027-01-26","佐藤","有休"],"3":["2027-01-27","佐藤"],"4":["2027-01-28","鈴木"]}}',
  )
})

describe('a rota', () => {
  const names = ['佐藤', '田中', '鈴木']
  const january = Array.from({ length: 31 }, (_, i) => `2027-01-${String(i + 1).padStart(2, '0')}`)
  const isOff = (date: string) =>
    new Date(date).getUTCDay() % 6 === 0 || ['2027-01-01', '2027-01-11'].includes(date)
  const working = january.filter((date) => !isOff(date))
  const sheet = {
    sheet: '勤務',
    rows: [
      ['日付', '曜日', '勤務者', '備考'],
      ...january.map((date) => [
        date,
        '日月火水木金土'[new Date(date).getUTCDay()],
        isOff(date) ? '休み' : names[working.indexOf(date) % 3],
        isOff(date) ? '休み' : '',
      ]),
    ],
  }
  const filled = async (rota: object) => {
    const file = await change([sheet, { sheet: '勤務', rota }])
    const rows = (await textOf(file)).split('\n').map((line) => line.split('\t'))
    return new Map(
      rows.flatMap(([, date = '', , person = '']) =>
        date.startsWith('2027') ? [[date, person]] : [],
      ),
    )
  }
  const check = (rota: Map<string, string>, absent: Record<string, string[]>) => {
    for (const [i, date] of january.entries()) {
      expect(rota.get(date) === '休み').toBe(isOff(date))
      expect(absent[rota.get(date) ?? ''] ?? []).not.toContain(date)
      if (!isOff(date) && i > 0) expect(rota.get(date)).not.toBe(rota.get(january[i - 1] ?? ''))
    }
  }
  const turns = (rota: Map<string, string>) =>
    [
      ...Map.groupBy(
        [...rota.values()].filter((one) => one !== '休み'),
        (one) => one,
      ).values(),
    ].map(({ length }) => length)

  it('fills again with nobody on two days in a row and few changes', async () => {
    const absent = {
      田中: ['2027-01-15', '2027-01-27'],
      佐藤: ['2027-01-18', '2027-01-19'],
      鈴木: ['2027-01-20', '2027-01-28'],
    }
    const rota = await filled({ absent })
    check(rota, absent)
    const changed = working.filter((date, i) => rota.get(date) !== names[i % 3])
    expect(changed.length).toBeLessThanOrEqual(6)
  })

  it('takes who must work, and new people with equal turns', async () => {
    const absent = { 高橋: ['2027-01-04'] }
    const rota = await filled({
      absent,
      assign: { '2027-01-20': '佐藤' },
      people: ['高橋'],
      balance: true,
    })
    check(rota, absent)
    expect(rota.get('2027-01-20')).toBe('佐藤')
    expect(turns(rota)).toHaveLength(4)
    expect(Math.max(...turns(rota)) - Math.min(...turns(rota))).toBeLessThanOrEqual(1)
  })

  it('tells what it changed, also when nothing had to', async () => {
    expect(
      await receiptOf([sheet, { sheet: '勤務', rota: { absent: { 田中さん: ['2027-01-04'] } } }]),
    ).toContain('"rota":"already met everything, so nothing changed"')
    expect(
      await receiptOf([
        sheet,
        { sheet: '勤務', rota: { absent: {}, assign: { '2027-01-04': '鈴木' } } },
      ]),
    ).toContain('2027-01-04: 佐藤 → 鈴木')
  })

  it.each([
    [{ set: { C5: '鈴木' } }, 'C5 belongs to a rota'],
    [{ rota: {} }, 'rota needs absent'],
    [{ rota: { absent: { 山田: ['2027-01-04'] } } }, 'Person 山田 is not in the rota'],
    [{ rota: { absent: { 佐藤: ['1/4'] } } }, 'not 1/4'],
    [
      { rota: { absent: { 佐藤: ['2027-01-04'] }, assign: { '2027-01-04': '佐藤' } } },
      '佐藤 is absent on 2027-01-04',
    ],
    [
      { rota: { absent: Object.fromEntries(names.map((name) => [name, ['2027-01-04']])) } },
      'Nobody is left for 2027-01-04',
    ],
  ])('refuses %o', async (wrong, reason) => {
    await expect(change([sheet, { sheet: '勤務', ...wrong }])).rejects.toThrow(reason)
  })
})

describe('a rota with two shifts', () => {
  const shifts = ['早番', '遅番']
  const made = {
    sheet: 'シフト',
    rota: {
      from: '2027-01-01',
      to: '2027-01-31',
      shifts,
      people: ['佐藤', '田中', '鈴木', '高橋'],
      closed: ['土', '日', '祝'],
      absent: { 田中: ['2027-01-05'] },
      notNextDay: [['遅番', '早番']],
    },
  }
  const rowsOf = async (changes: unknown[]) =>
    (await textOf(await change(changes)))
      .split('\n')
      .map((line) => line.split('\t').slice(1))
      .filter(([date]) => date?.startsWith('2027'))
  const check = (rows: string[][]) => {
    for (const [i, [date = '', weekday, early, late, note]] of rows.entries()) {
      const holiday = { '2027-01-01': '元日', '2027-01-11': '成人の日' }[date]
      expect(note || undefined).toBe(holiday)
      if (holiday || weekday === '土' || weekday === '日') {
        expect([early, late]).toEqual(['休み', '休み'])
        continue
      }
      expect(early).not.toBe(late)
      expect(rows[i - 1]?.[3]).not.toBe(early)
    }
    return shifts.map((_, i) => Map.groupBy(rows, (row) => row[2 + i]))
  }

  it('is made from its conditions with even turns, and says why a day is closed', async () => {
    const rows = await rowsOf([made])
    expect(rows).toHaveLength(31)
    for (const turns of check(rows)) {
      const counts = made.rota.people.map((name) => turns.get(name)?.length ?? 0)
      expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1)
    }
    expect(rows[4]).not.toContain('田中')
  })

  it('takes several people a day, and works on holidays unless they are closed', async () => {
    const rota = {
      from: '2027-01-09',
      to: '2027-01-15',
      people: ['佐藤', '田中', '鈴木'],
      closed: ['水'],
      need: 2,
    }
    const rows = await rowsOf([{ sheet: '店', rota }])
    expect(rows.map(([, , names = '']) => names.split('、').length)).toEqual([2, 2, 2, 2, 1, 2, 2])
    expect(rows[4]?.[2]).toBe('休み')
    expect(rows[2]?.[3]).toBe('成人の日')
  })

  it('keeps its habits when it changes, also those that are not told again', async () => {
    const rota = { absent: { 佐藤: ['2027-01-18', '2027-01-19'] }, cannot: { 鈴木: ['遅番'] } }
    const [, late] = check(await rowsOf([made, { sheet: 'シフト', rota }]))
    expect(late?.has('鈴木')).toBe(false)
    const again = { absent: {}, assign: { '2027-01-20': { 早番: '鈴木' } } }
    const rows = await rowsOf([made, { sheet: 'シフト', rota }, { sheet: 'シフト', rota: again }])
    expect(check(rows)[1]?.has('鈴木')).toBe(false)
    expect(rows[19]?.[2]).toBe('鈴木')
  })

  it.each([
    [{ rota: { absent: {}, assign: { '2027-01-20': '鈴木' } } }, 'Name the shift for 2027-01-20'],
    [
      { rota: { absent: {}, cannot: { 佐藤: '遅番', 田中: '遅番', 鈴木: '遅番' }, maxInRow: 1 } },
      'No rota was found that meets every condition',
    ],
    [{ set: { C5: '鈴木' } }, 'C5 belongs to a rota'],
    [{ rota: { absent: {}, people: ['=1+1'] } }, 'must not start like a formula'],
    [{ sheet: '別', rota: { ...made.rota, closed: undefined } }, 'needs closed'],
  ])('refuses %o', async (wrong, reason) => {
    await expect(change([made, { sheet: 'シフト', ...wrong }])).rejects.toThrow(reason)
  })
})

it('does not give anybody two days in a row in a new rota, unless too few can work', async () => {
  const namesIn = async (absent: Record<string, string[]>) => {
    const rota = {
      from: '2027-01-01',
      to: '2027-01-31',
      people: ['佐藤', '田中', '鈴木'],
      closed: [],
      absent,
    }
    return (await textOf(await change([{ sheet: '当番', rota }])))
      .split('\n')
      .flatMap((line) => /\t2027-01-\d\d\t.\t(..)/.exec(line)?.[1] ?? [])
  }
  const usual = await namesIn({})
  expect(usual).toHaveLength(31)
  expect(usual.filter((name, i) => name === usual[i - 1])).toEqual([])
  const away = ['2027-01-05', '2027-01-06']
  const few = await namesIn({ 佐藤: away, 田中: away })
  expect(few.slice(4, 6)).toEqual(['鈴木', '鈴木'])
})

describe('a rota with a row per person', () => {
  const people = ['佐藤', '田中', '鈴木', '高橋', '伊藤']
  const made = {
    sheet: '1月',
    rota: {
      from: '2027-01-01',
      to: '2027-01-31',
      shifts: ['早番', '遅番'],
      people,
      closed: [],
      notNextDay: [['遅番', '早番']],
      maxInRow: 5,
      rowPer: 'person',
    },
  }
  const gridOf = async (changes: unknown[]) => {
    const lines = (await textOf(await change(changes)))
      .split('\n')
      .map((line) => line.split('\t').slice(1))
    const head = lines.find((line) => line.length > 20) ?? []
    const rows = lines.filter(([name = '']) => /^[佐田鈴高伊林]/.test(name))
    return { head, rows: new Map(rows.map(([name = '', ...marks]) => [name, marks.slice(0, 31)])) }
  }
  const check = (rows: Map<string, string[]>, early = '早', late = '遅') => {
    for (let day = 0; day < 31; day++) {
      const marks = [...rows.values()].map((one) => one[day])
      expect(marks.filter((mark) => mark === early)).toHaveLength(1)
      expect(marks.filter((mark) => mark === late)).toHaveLength(1)
      for (const one of rows.values()) expect([one[day], one[day + 1]]).not.toEqual([late, early])
    }
    for (const one of rows.values())
      expect(
        one.map((mark) => (mark === early || mark === late ? 'o' : ' ')).join(''),
      ).not.toContain('oooooo')
  }

  it('is made with marks, days and counts', async () => {
    const { head, rows } = await gridOf([made])
    expect(head.slice(0, 2)).toEqual(['名前', '2027-01-01'])
    expect([...rows.keys()]).toEqual(people)
    check(rows)
    const file = await change([made])
    expect(partOf(file, 'xl/worksheets/sheet1.xml')).toContain('COUNTIF(B3:AF3,&quot;早&quot;)')
    expect(partOf(file, 'xl/worksheets/sheet1.xml')).toContain('orientation="landscape"')
  })

  it('works on holidays unless they are named as days off', async () => {
    const closing = (closed: string[]) => [{ ...made, rota: { ...made.rota, closed } }]
    await expect(change(closing(['2027-01-01', '2027-01-11']))).rejects.toThrow(
      'closed lists every national holiday by its date: 2027-01-01, 2027-01-11',
    )
    const restingOn = async (closed: string[]) => {
      const marks = [...(await gridOf(closing(closed))).rows.values()]
      return marks[0]?.flatMap((_, day) =>
        marks.every((one) => one[day] === '休') ? [day + 1] : [],
      )
    }
    expect(await restingOn(['2027-01-01'])).toEqual([1])
    expect(await restingOn(['祝'])).toEqual([1, 11])
  })

  it('changes for absences, and for people who come and go', async () => {
    const rota = {
      absent: { 佐藤: ['2027-01-18', '2027-01-19'] },
      without: ['高橋'],
      people: ['林'],
    }
    const { rows } = await gridOf([made, { sheet: '1月', rota }])
    expect([...rows.keys()]).toEqual(['佐藤', '田中', '鈴木', '伊藤', '林'])
    check(rows)
    expect(rows.get('佐藤')?.slice(17, 19)).toEqual(['休', '休'])
  })

  it('reads one that the user made, with the numbers of the days and leave', async () => {
    const { rows } = await gridOf([made])
    const marks = [...rows].map(([name, one]) => [
      name,
      ...one.map((mark, day) =>
        name === '伊藤' && day === 9 ? '有休' : ({ 早: 'A', 遅: 'B' }[mark] ?? ''),
      ),
    ])
    const own = {
      sheet: 'シフト',
      headerRow: 2,
      rows: [
        ['2027年1月 シフト表'],
        ['氏名', ...Array.from({ length: 31 }, (_, i) => i + 1)],
        ...marks,
      ],
    }
    const changed = await gridOf([
      own,
      { sheet: 'シフト', rota: { absent: { 田中: ['2027-01-04', '2027-01-05'] } } },
    ])
    expect(changed.rows.get('伊藤')?.[9]).toBe('有休')
    expect(changed.rows.get('田中')?.slice(3, 5)).toEqual(['', ''])
    await expect(change([own, { sheet: 'シフト', set: { E5: 'A' } }])).rejects.toThrow(
      'E5 belongs to a rota',
    )
  })
})

it('refuses work on holidays in a rota whose weekends are free, unless it is meant', async () => {
  const people = ['佐藤', '田中', '鈴木']
  const rota = (weekends: boolean) =>
    Array.from({ length: 14 }, (_, i) => [
      `2027-01-${String(i + 5).padStart(2, '0')}`,
      !weekends && [4, 5, 11, 12].includes(i) ? '休み' : people[i % 3],
    ])
  const table = (weekends: boolean, options?: object) =>
    receiptOf([{ sheet: '勤務', rows: rota(weekends), ...options }])
  await expect(table(false)).rejects.toThrow('2027-01-11 (成人の日, row 7)')
  expect(await table(true)).toContain('a.xlsx')
  expect(await table(false, { worksOnHolidays: true })).toContain('a.xlsx')
})

it('refuses a weekday that is not that of the date beside it', async () => {
  const table = (weekday: string) => [
    {
      sheet: '勤務',
      rows: [
        ['日付', '曜日'],
        ['2027-01-18', weekday],
      ],
    },
  ]
  await expect(receiptOf(table('日'))).rejects.toThrow('2027-01-18 in row 2 is 月, not 日')
  expect(await receiptOf(table('月曜日'))).toContain('a.xlsx')
  expect(await receiptOf(table('日勤'))).toContain('a.xlsx')
})

it('tells the dates that a table with a row per date leaves out', async () => {
  const days = Array.from({ length: 14 }, (_, i) => `2027-01-${String(i + 4).padStart(2, '0')}`)
  const table = (dates: string[]) => [
    { sheet: '勤務', rows: [['日付'], ...dates.map((date) => [date])] },
  ]
  const without = days.filter((date) => !['2027-01-08', '2027-01-09', '2027-01-15'].includes(date))
  expect(await receiptOf(table(without))).toContain(
    '"datesWithoutRow":{"金":["2027-01-08","2027-01-15"],"土":["2027-01-09"]}',
  )
  expect(await receiptOf(table(days))).not.toContain('datesWithoutRow')
})

it('names functions newer than the format as Excel stores them', async () => {
  const file = await change(
    [{ sheet: '売上', set: { F3: '=XLOOKUP(B3,単価!A2:A3,単価!B2:B3)&"IFS("' } }],
    await sales(),
  )
  expect(partOf(file, 'xl/worksheets/sheet1.xml')).toContain(
    '<f>_xlfn.XLOOKUP(B3,単価!A2:A3,単価!B2:B3)&amp;&quot;IFS(&quot;</f><v>100IFS(</v>',
  )
})

it.each([
  [{ set: { E4: '=C3' }, sort: { by: 'C' } }, 'uses other rows of the table'],
  [{ sort: { by: '粗利' } }, '売上 has no column 粗利'],
  [{ dropdowns: { 'D3:D5': ['a,b'] } }, 'Write them into cells'],
  [{ rules: [{ where: { D: '未' }, format: { size: 9 } }] }, 'The format of a rule takes'],
])(
  'refuses what would be wrong in a table: %o',
  async ({ set, ...wrong }: object & { set?: object }, reason) => {
    const file = await change([{ sheet: '売上', ...(set && { set }) }], await sales())
    await expect(change([{ sheet: '売上', ...wrong }], file)).rejects.toThrow(reason)
  },
)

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
  ['VLOOKUP("小暮",A:B,2,FALSE)*2', 501],
  ['IFERROR(VLOOKUP("本多",A:B,2,FALSE),"なし")', 'なし'],
  ['_xlfn.XLOOKUP("小暮",A1:A3,B1:B3)', 250.5],
  ['INDEX(B1:B3,MATCH("小暮",A1:A3,0))', 250.5],
  ['LOOKUP(1,B1:B3)', undefined],
  ['SUMIFS(B:B,A:A,"佐*",B:B,">=100")', 100],
  ['TEXT(DATE(2026,1,31),"yyyy年m月")&LEFT("abc")', '2026年1月a'],
  ['MONTH(EDATE("2026-01-31",1))*100+DAY(EDATE("2026-01-31",1))', 228],
  ['DAY(EOMONTH(DATE(2026,2,1),0))', 28],
  ['TEXT(1234.5,"#,##0")', '1,235'],
  ['TEXT(DATE(2026,1,5),"yy/mm/dd")', '26/01/05'],
  ['TEXT(DATE(2026,1,5),"ddd")', undefined],
  ['SUMPRODUCT(B1:B3,B1:B3)', 75250.25],
  ['RANK(B1,B$1:B$3)', 2],
  ['IFS(B1>200,"大",B1>50,"中")', '中'],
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
