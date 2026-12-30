import { inflateRawSync } from 'node:zlib'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vite-plus/test'
import { sampleNumberedDocument, zip } from '../../testing/office.ts'
import { createOfficeReader } from '../office/read.ts'
import { createCodeExecutor } from './execute.ts'

const read = createOfficeReader(env.CODE_LOADER, 'reader')
const textOf = async (bytes: Uint8Array) => (await read(bytes, Number.MAX_SAFE_INTEGER)).text

async function run(filename: string, bytes: Uint8Array<ArrayBuffer>, code: string, input: unknown) {
  const made: Uint8Array[] = []
  const execute = createCodeExecutor(env.CODE_LOADER, 'office-edit', {
    read: async () => ({ filename, mediaType: 'application/octet-stream', bytes }),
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
  const result = await execute(
    { code, input, files: ['in'] },
    async () => undefined,
    undefined,
    () => undefined,
  )
  const [file] = made
  if (!file) throw new Error('No file was made')
  return { file, result: JSON.stringify(result) }
}

const edit = (
  kind: 'docx' | 'pptx',
  changes: unknown[],
  bytes = kind === 'docx' ? letter() : deck(),
) =>
  run(
    `in.${kind}`,
    bytes,
    `import { editWord, editSlides } from 'office-edit'
      export default async (changes, [file]) => ({
        files: [{ filename: 'out.${kind}', mediaType: 'application/octet-stream', bytes: await ${kind === 'docx' ? 'editWord' : 'editSlides'}(file.bytes, changes) }],
      })`,
    changes,
  )

function partOf(file: Uint8Array, name: string): string {
  const packed = Buffer.from(file)
  const header = packed.readUInt32LE(packed.lastIndexOf(name) - 4)
  const start = header + 30 + packed.readUInt16LE(header + 26) + packed.readUInt16LE(header + 28)
  return inflateRawSync(packed.subarray(start)).toString()
}
const bodyOf = (file: Uint8Array) => partOf(file, 'word/document.xml')

const line = (text: string, style = '') =>
  `<w:p>${style && `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>`}<w:r><w:t>${text}</w:t></w:r></w:p>`
const wordRow = (cells: string[]) =>
  `<w:tr>${cells.map((text) => `<w:tc><w:tcPr><w:shd w:fill="EEEEEE"/></w:tcPr>${line(text)}</w:tc>`).join('')}</w:tr>`

const letter = () =>
  zip({
    '[Content_Types].xml': '<Types></Types>',
    'word/document.xml': `<w:document><w:body>${line('ご案内', 'T')}${line('1. 日程', 'H')}<w:p><w:r><w:t>出発は</w:t></w:r><w:r><w:rPr><w:color w:val="C00000"/></w:rPr><w:t>11月13日</w:t></w:r><w:r><w:t>（金）です</w:t></w:r></w:p><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>${wordRow(['項目', '金額'])}${wordRow(['宿泊費', '18,000円'])}</w:tbl>${line('2. 持ち物', 'H')}${line('保険証', 'L')}${line('雨具', 'L')}<w:sectPr/></w:body></w:document>`,
    'word/header1.xml': `<w:hdr>${line('総務部')}</w:hdr>`,
    'word/styles.xml':
      '<w:styles><w:style w:styleId="T"><w:name w:val="Title"/></w:style><w:style w:styleId="H"><w:name w:val="heading 1"/></w:style><w:style w:styleId="B"><w:name w:val="Base"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style><w:style w:styleId="L"><w:name w:val="List"/><w:basedOn w:val="B"/></w:style></w:styles>',
  })

const shape = (type: string, lines: string[]) =>
  `<p:sp><p:nvSpPr><p:nvPr><p:ph type="${type}"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/>${lines
    .map((text) => `<a:p><a:r><a:rPr b="1"/><a:t>${text}</a:t></a:r></a:p>`)
    .join('')}</p:txBody></p:sp>`
const slide = (shapes: string) =>
  `<p:sld><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${shapes}</p:spTree></p:cSld></p:sld>`
const cells = (texts: string[]) =>
  `<a:tr h="100">${texts.map((text) => `<a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></a:txBody></a:tc>`).join('')}</a:tr>`

const deck = () =>
  zip({
    '[Content_Types].xml': '<Types></Types>',
    'ppt/presentation.xml':
      '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels':
      '<Relationships><Relationship Id="rId1" Type="http://x/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://x/slide" Target="slides/slide2.xml"/></Relationships>',
    'ppt/slides/slide1.xml': slide(
      shape('title', ['日程']) + shape('body', ['13日 出発', '14日 帰着']),
    ),
    'ppt/slides/_rels/slide1.xml.rels':
      '<Relationships><Relationship Id="rId1" Type="http://x/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://x/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>',
    'ppt/notesSlides/notesSlide1.xml':
      '<p:notes><a:p><a:r><a:t>13日と伝える</a:t></a:r></a:p></p:notes>',
    'ppt/slides/slide2.xml': slide(
      `${shape('title', ['費用'])}<p:graphicFrame><p:xfrm><a:off x="0" y="0"/><a:ext cx="500" cy="200"/></p:xfrm><a:graphic><a:graphicData><a:tbl>${cells(['項目', '金額'])}${cells(['宿泊費', '18,000円'])}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`,
    ),
    'ppt/slides/_rels/slide2.xml.rels': '<Relationships></Relationships>',
  })

it('replaces only the part of a text that differs, across its formats', async () => {
  const { file, result } = await edit('docx', [
    { replace: '出発は11月13日（金）', with: '出発は11月20日（金）' },
  ])
  expect(bodyOf(file)).toContain(
    '<w:rPr><w:color w:val="C00000"/></w:rPr><w:t xml:space="preserve">11月20日</w:t>',
  )
  expect(bodyOf(file)).toContain('<w:t>（金）です</w:t>')
  expect(result).toContain('出発は11月20日（金）です')
})

it('adds a chapter at the end with the looks the document has, and tells where', async () => {
  const { file, result } = await edit('docx', [
    { add: [{ heading: '3. 連絡先' }, { text: '内線210' }, { bullet: '受付' }] },
  ])
  const added = bodyOf(file).slice(bodyOf(file).indexOf('雨具'))
  expect(added).toMatch(/"H"\/>.*3\. 連絡先.*内線210.*"L"\/>.*受付.*<w:sectPr\/>/)
  expect(added.slice(added.indexOf('連絡先'), added.indexOf('内線210'))).not.toContain('pStyle')
  expect(result).toMatch(/雨具.*3\. 連絡先.*the end/)
})

it.each([
  ['第2条 秘密保持', '（ア）外部に出さない', '⟨第2条⟩ 秘密保持', '⟨(ア)⟩ 外部に出さない'],
  ['第9条 1.5倍の規定', '（ア）1.5倍とする', '⟨第2条⟩ 1.5倍の規定', '⟨(ア)⟩ 1.5倍とする'],
  ['秘密保持', '第三者に出さない', '⟨第2条⟩ 秘密保持', '⟨(ア)⟩ 第三者に出さない'],
])('leaves the numbers of %s to Word', async (heading, bullet, ...expected) => {
  const { file } = await edit(
    'docx',
    [{ add: [{ heading }, { bullet }], before: '委託料' }],
    sampleNumberedDocument(),
  )
  expect(await textOf(file)).toContain(`⟨(イ)⟩ 開発\n${expected.join('\n')}\n⟨第3条⟩ 委託料`)
})

it('makes a text with a typed number an item of the list, and tells the numbers', async () => {
  const { result } = await edit(
    'docx',
    [{ add: [{ heading: '第9条 秘密保持' }, { text: '(ア) 外部に出さない' }], before: '委託料' }],
    sampleNumberedDocument(),
  )
  expect(result).toContain('⟨第2条⟩ 秘密保持')
  expect(result).toContain('⟨(ア)⟩ 外部に出さない')
  expect(result).toContain('⟨第3条⟩ 委託料')
})

it('adds rows and tables that look like those of the document', async () => {
  const { file } = await edit('docx', [
    { addRows: [['会費', '5,000円']], afterRow: '宿泊費' },
    { add: [{ table: [['係', '内線', '階']] }] },
    { deleteRow: '項目' },
  ])
  expect(await textOf(file)).toContain('宿泊費\t18,000円\n会費\t5,000円\n2. 持ち物')
  expect(bodyOf(file).match(/EEEEEE/g)).toHaveLength(7)
  expect(bodyOf(file)).toContain('<w:gridCol w:w="2666"/>')
})

it('changes headers and formats, and deletes paragraphs', async () => {
  const { file } = await edit('docx', [
    { replace: '総務部', with: '人事部' },
    { format: '雨具', bold: true, color: '#1f4e79', size: 12 },
    { delete: '保険証' },
  ])
  expect(partOf(file, 'word/header1.xml')).toContain('人事部')
  expect(bodyOf(file)).toContain(
    '<w:rPr><w:b/><w:color w:val="1F4E79"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>',
  )
  expect(bodyOf(file)).not.toContain('保険証')
})

it('changes the text, notes and tables of slides', async () => {
  const { file } = await edit('pptx', [
    { replace: '13日', with: '20日', slide: 1 },
    { addRows: [['会費', '5,000円']], afterRow: '宿泊費' },
  ])
  expect(await textOf(file)).toMatch(/20日 出発\n14日 帰着[^]*20日と伝える[^]*会費\t5,000円/)
  expect(partOf(file, 'ppt/slides/slide2.xml')).toContain('cx="500" cy="300"')
})

it('adds, moves and deletes slides', async () => {
  const { file, result } = await edit('pptx', [
    { addSlide: { title: '持ち物', body: ['雨具', '靴'] }, like: 2 },
    { moveSlide: 3, to: 1 },
    { deleteSlide: 2 },
  ])
  expect(await textOf(file)).toMatch(/持ち物\n雨具\n靴[^]*費用/)
  expect(await textOf(file)).not.toMatch(/日程|伝える/)
  expect(partOf(file, 'ppt/slides/slide3.xml').match(/<a:rPr b="1"\/>/g)).toHaveLength(3)
  expect(result.replaceAll('\\', '')).toContain('["持ち物","費用"]')
})

const reviewed = async (changes: unknown[], options: { track?: boolean } = {}) => {
  const { file } = await run(
    'in.docx',
    letter(),
    `import { editWord } from 'office-edit'
      export default async ([changes, options], [file]) => ({
        files: [{ filename: 'out.docx', mediaType: 'application/octet-stream', bytes: await editWord(file.bytes, changes, options) }],
      })`,
    [changes, options],
  )
  return file
}

it('adds a table of contents, page numbers and a footer, which the reader tells', async () => {
  const { file, result } = await edit('docx', [
    { add: [{ toc: true }], after: 'ご案内' },
    { pageNumbers: true },
    { footer: '社外秘' },
  ])
  expect(result).toContain('Word fills in the page numbers')
  const body = bodyOf(file)
  expect(body).toContain('w:dirty="true"')
  expect(body.match(/w:anchor="(\w+)"/g)).toHaveLength(2)
  for (const [, name] of body.matchAll(/w:anchor="(\w+)"/g))
    expect(body).toContain(`w:name="${name}"`)
  expect(body).toMatch(/<w:sectPr><w:footerReference [^>]*w:type="default" r:id="rIdChart1"\/>/)
  expect(partOf(file, 'word/footer1.xml')).toMatch(/instr=" PAGE ".*社外秘/)
  expect(partOf(file, '[Content_Types].xml')).toContain('/word/footer1.xml')
  expect(await textOf(file)).toMatch(
    /ご案内\n目次\n1\. 日程\n2\. 持ち物\n[^]*\[Footer, with page numbers\]/,
  )
  await expect(edit('docx', [{ pageNumbers: true }], new Uint8Array(file))).rejects.toThrow(
    'numbered already',
  )
})

it('keeps the empty cells of a table in place, and deletes a whole table', async () => {
  const { file, result } = await edit('docx', [
    {
      add: [
        {
          table: [
            ['課題', '原因', '対策'],
            ['会場', '', '予約'],
          ],
        },
      ],
      after: '2. 持ち物',
    },
  ])
  expect(result).toContain('| 課題 | 原因 | 対策 |')
  expect(await textOf(file)).toContain('課題\t原因\t対策\n会場\t\t予約\n')
  const { file: without } = await edit('docx', [{ deleteTable: '宿泊費' }], new Uint8Array(file))
  expect(bodyOf(without).match(/<w:tbl>/g)).toHaveLength(1)
  expect(await textOf(without)).not.toContain('宿泊費')
})

it('replaces within the chapter of a heading', async () => {
  const { file } = await edit('docx', [
    { add: [{ text: '出発は11月13日' }] },
    { replace: '11月13日', with: '11月20日', in: '1. 日程' },
  ])
  expect(await textOf(file)).toMatch(/11月20日（金）[^]*出発は11月13日/)
})

it('takes a paragraph before the cell of a table with the same text', async () => {
  const { file } = await edit('docx', [
    { add: [{ table: [['品名'], ['保険証'], ['雨具']] }], after: '2. 持ち物' },
    { delete: '保険証' },
    { delete: '雨具' },
  ])
  expect(await textOf(file)).toContain('2. 持ち物\n品名\n保険証\n雨具\n')
  expect((await textOf(file)).match(/保険証/g)).toHaveLength(1)
})

it('puts a real table on a slide', async () => {
  const { file } = await edit('pptx', [
    {
      table: [
        ['行程', '費用'],
        ['出発', '1,200円'],
        ['帰着', ''],
      ],
      slide: 1,
    },
    {
      addSlide: {
        title: '予定',
        table: [
          ['月', '内容'],
          ['1月', '契約'],
        ],
      },
    },
  ])
  const slideXml = partOf(file, 'ppt/slides/slide1.xml')
  expect(slideXml).not.toContain('type="body"')
  expect(slideXml).toMatch(/<a:pPr algn="r"\/><a:r><a:rPr [^>]*\/><a:t>1,200円/)
  const text = await textOf(file)
  expect(text).toContain('日程\n行程\t費用\n出発\t1,200円\n帰着\t\n')
  expect(text).toContain('[Slide 3]\n予定\n月\t内容\n1月\t契約\n')
})

it('makes the notes of a slide with the master they need', async () => {
  const { file } = await edit(
    'pptx',
    [
      { notes: '一行目\n二行目', slide: 1 },
      { notes: '費用の説明', slide: 2 },
      { notes: '書き直し', slide: 1 },
    ],
    zip({
      '[Content_Types].xml': '<Types></Types>',
      'ppt/presentation.xml':
        '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>',
      'ppt/_rels/presentation.xml.rels':
        '<Relationships><Relationship Id="rId1" Type="http://x/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://x/slide" Target="slides/slide2.xml"/><Relationship Id="rId3" Type="http://x/slideMaster" Target="slideMasters/slideMaster1.xml"/></Relationships>',
      'ppt/slideMasters/slideMaster1.xml': '<p:sldMaster/>',
      'ppt/slideMasters/_rels/slideMaster1.xml.rels':
        '<Relationships><Relationship Id="rId1" Type="http://x/theme" Target="../theme/theme1.xml"/></Relationships>',
      'ppt/theme/theme1.xml': '<a:theme/>',
      'ppt/slides/slide1.xml': slide(shape('title', ['日程'])),
      'ppt/slides/slide2.xml': slide(shape('title', ['費用'])),
    }),
  )
  expect(await textOf(file)).toBe(
    '[Slide 1]\n日程\n[Notes]\n書き直し\n\n[Slide 2]\n費用\n[Notes]\n費用の説明\n\n',
  )
  expect(partOf(file, 'ppt/presentation.xml').match(/<p:notesMasterId /g)).toHaveLength(1)
  expect(partOf(file, 'ppt/theme/theme2.xml')).toBe('<a:theme/>')
})

it('tracks changes by whole words, which the reader tells and which can be accepted', async () => {
  const changes = [
    { replace: '11月13日', with: '11月20日' },
    { delete: '保険証' },
    { deleteRow: '宿泊費' },
    { addRows: [['会費', '5,000円']], afterRow: '項目' },
    { add: ['靴'], after: '雨具' },
    { format: '雨具', bold: true },
  ]
  const tracked = await reviewed(changes, { track: true })
  const body = bodyOf(tracked)
  expect(body).toMatch(/<w:delText[^>]*>13</)
  expect(body).toMatch(/<w:trPr><w:del /)
  expect(body).toMatch(/<w:rPrChange /)
  const text = await textOf(tracked)
  expect(text).toContain('出発は11月20日（金）です')
  expect(text).toMatch(/\[Tracked changes\][^]*Kodama deleted "13"[^]*Kodama inserted "靴"/)
  const accepted = await reviewed([...changes, { acceptChanges: true }], { track: true })
  expect(bodyOf(accepted)).not.toMatch(/<w:(?:ins|del|rPrChange)\b/)
  expect(await textOf(accepted)).toBe(await textOf(await reviewed(changes)))
})

it('puts a comment outside of a tracked insertion that it covers a part of', async () => {
  const file = await reviewed(
    [
      { replace: '11月13日', with: '11月20日' },
      { comment: '祝日です', on: '20' },
      { comment: '年も書く', on: '出発は11月2' },
    ],
    { track: true },
  )
  expect(bodyOf(file)).not.toMatch(/<w:ins [^>]*>(?:(?!<\/w:ins>).)*<w:comment/)
  const text = await textOf(file)
  expect(text).toContain('Kodama on "20": 祝日です\nKodama on "出発は11月2": 年も書く')
  expect(text).toContain('Kodama inserted "2"\nKodama inserted "0"')
  const ids = [...bodyOf(file).matchAll(/<w:(?:ins|del) w:id="(\d+)"/g)].map(([, id]) => id)
  expect(new Set(ids).size).toBe(ids.length)
})

it('adds and deletes comments, which the reader tells with their place', async () => {
  const comments = [
    { comment: '曜日も確認', on: '13日（金）' },
    { comment: '傘も可', on: '雨具' },
  ]
  expect(await textOf(await reviewed(comments))).toContain(
    '[Comments]\nKodama on "13日（金）": 曜日も確認\nKodama on "雨具": 傘も可\n',
  )
  const left = await reviewed([...comments, { deleteComment: '傘' }])
  expect(await textOf(left)).not.toContain('傘')
  expect(bodyOf(left).match(/w:commentRangeStart/g)).toHaveLength(1)
})

it.each([
  ['docx', { comment: '確認', on: 'ない' }, 'No paragraph has the text "ない"'],
  ['docx', { acceptChanges: true }, 'no tracked changes'],
  ['docx', { deleteComment: true }, 'no comments'],
  ['docx', { replace: 'ない', with: 'x' }, 'Nothing has the text "ない"'],
  ['docx', { addRows: [['会費']], afterRow: '宿泊費' }, 'needs 2 texts'],
  ['docx', { add: [{ heading: '3. 連絡先' }], after: '保険証' }, 'would split a list'],
  ['docx', { replace: '保険証', add: 'x' }, 'Each change needs one of'],
  ['docx', { delete: '保険証', color: 'FF0000' }, 'delete takes nothing else, not color'],
  ['docx', { addRows: [['合計', '=SUM(B2:B2)']], afterRow: '宿泊費' }, 'does not calculate'],
  ['pptx', { table: [['合計', '=B2+B3']], slide: 1 }, 'does not calculate'],
  ['pptx', { deleteSlide: 9 }, 'a slide number from 1 to 2'],
] as const)('refuses a change to a %s that would be wrong: %o', async (kind, change, reason) => {
  await expect(Promise.resolve(edit(kind, [change]))).rejects.toThrow(reason)
})

it('does not report the changes of a run that failed', async () => {
  await expect(
    Promise.resolve(edit('docx', [{ delete: '保険証' }, { delete: 'ない' }])),
  ).rejects.toThrow('ない')
  const { result } = await edit('docx', [{ delete: '雨具' }])
  expect(result.replaceAll('\\', '')).not.toContain('["保険証"]')
})

it('tells the changes next to a result of the code itself', async () => {
  const { result } = await run(
    'in.docx',
    letter(),
    `import { editWord } from 'office-edit'
      export default async (_, [file]) => ({
        result: { done: true },
        files: [{ filename: 'out.docx', mediaType: 'application/octet-stream', bytes: await editWord(file.bytes, [{ delete: '雨具' }]) }],
      })`,
    null,
  )
  expect(result.replaceAll('\\', '')).toMatch(/"done":true,"changes":.*雨具/)
})

it('refuses a document made again without its design unless that was asked', async () => {
  const again = (more: string) =>
    run(
      'in.docx',
      letter(),
      `import { editWord } from 'office-edit'
        import { openPackage, writeZip } from 'office-package'
        export default async (_, [file]) => {
          const office = openPackage(file.bytes)
          office.parts.delete('word/header1.xml')
          return { files: [{ filename: 'out.docx', mediaType: 'application/octet-stream', bytes: await writeZip(office.parts)${more} }] }
        }`,
      null,
    )
  await expect(Promise.resolve(again(''))).rejects.toThrow('lost these parts of in.docx: headers')
  expect((await again(', redesigned: true')).file.byteLength).toBeGreaterThan(0)
})
