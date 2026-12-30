import { Buffer } from 'node:buffer'
import { crc32, deflateRawSync } from 'node:zlib'

export function zip(files: Record<string, string>): Uint8Array<ArrayBuffer> {
  const local: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const path = Buffer.from(name)
    const packed = deflateRawSync(content)
    const fields = Buffer.alloc(26)
    fields.writeUInt16LE(20, 0)
    fields.writeUInt16LE(8, 4)
    fields.writeUInt32LE(crc32(content), 10)
    fields.writeUInt32LE(packed.length, 14)
    fields.writeUInt32LE(Buffer.byteLength(content), 18)
    fields.writeUInt16LE(path.length, 22)
    const at = Buffer.alloc(14)
    at.writeUInt32LE(offset, 10)
    central.push(Buffer.from('PK\u0001\u0002\u0014\u0000', 'latin1'), fields, at, path)
    local.push(Buffer.from('PK\u0003\u0004', 'latin1'), fields, path, packed)
    offset += 30 + path.length + packed.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...local, directory, end]))
}

const relationships = (targets: Record<string, [type: string, target: string]>) =>
  `<Relationships>${Object.entries(targets)
    .map(
      ([id, [type, target]]) =>
        `<Relationship Id="${id}" Type="http://x/${type}" Target="${target}"/>`,
    )
    .join('')}</Relationships>`

export const sampleDocument = (body: string) =>
  zip({
    '[Content_Types].xml': '<Types></Types>',
    'word/document.xml': `<w:document><w:body>${body}</w:body></w:document>`,
  })

export function sampleNumberedDocument() {
  const p = (text: string, look = '') =>
    `<w:p><w:pPr>${look}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`
  const list = (id: number, level = 0) =>
    `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr>`
  const level = (at: number, format: string, text: string, style = '') =>
    `<w:lvl w:ilvl="${at}"><w:start w:val="1"/><w:numFmt w:val="${format}"/>${style}<w:lvlText w:val="${text}"/></w:lvl>`
  const abstracts = [
    level(0, 'decimal', '第%1条', '<w:pStyle w:val="Clause"/>') +
      level(1, 'aiueoFullWidth', '(%2)'),
    level(0, 'bullet', ''),
    level(0, 'japaneseCounting', '%1'),
    level(0, 'decimalEnclosedCircle', '%1'),
  ]
  const cell = (text: string, look = '') => `<w:tc>${p(text, look)}</w:tc>`
  const old = `<w:pPrChange><w:pPr>${list(2)}</w:pPr></w:pPrChange>`
  return zip({
    '[Content_Types].xml': '<Types></Types>',
    'word/document.xml': `<w:document><w:body>${[
      p('業務委託契約書', '<w:pStyle w:val="Title"/>'),
      p('目的', '<w:pStyle w:val="Clause"/>'),
      p('前文', old),
      p('設計', list(1, 1)),
      p('開発', list(1, 1)),
      p('委託料', '<w:pStyle w:val="Clause"/>'),
      p('月額', list(1, 1)),
      p('税別', list(2)),
      p('別の番号', list(3)),
      `<w:tbl><w:tr>${cell('項目', list(4))}${cell('金額')}</w:tr><w:tr>${cell('会場費', list(4))}${cell('10')}</w:tr></w:tbl>`,
    ].join('')}</w:body></w:document>`,
    'word/styles.xml':
      '<w:styles><w:style w:styleId="Title"><w:name w:val="Title"/></w:style><w:style w:styleId="Heading2"><w:name w:val="heading 2"/></w:style><w:style w:styleId="Clause"><w:name w:val="条"/><w:basedOn w:val="Heading2"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style></w:styles>',
    'word/numbering.xml': `<w:numbering>${abstracts
      .map((levels, id) => `<w:abstractNum w:abstractNumId="${id}">${levels}</w:abstractNum>`)
      .join('')}${abstracts
      .map(
        (_, id) =>
          `<w:num w:numId="${id + 1}"><w:abstractNumId w:val="${id}"/>${id === 2 ? '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="5"/></w:lvlOverride>' : ''}</w:num>`,
      )
      .join('')}</w:numbering>`,
  })
}

export const sampleWorkbook = (rows: string, strings = '', styles = '') =>
  zip({
    '[Content_Types].xml': '<Types></Types>',
    'xl/workbook.xml':
      '<workbook><sheets><sheet name="売上" sheetId="1" state="visible" r:id="rId1"/><sheet name="控え" sheetId="2" state="hidden" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': relationships({
      rId1: ['worksheet', 'worksheets/sheet1.xml'],
      rId2: ['worksheet', '/xl/worksheets/sheet2.xml'],
    }),
    'xl/sharedStrings.xml': `<sst>${strings}</sst>`,
    'xl/styles.xml': `<styleSheet>${styles}</styleSheet>`,
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${rows}</sheetData></worksheet>`,
    'xl/worksheets/sheet2.xml':
      '<worksheet><sheetData><row r="1"><c r="A1"><v>9</v></c></row></sheetData></worksheet>',
  })

export const sampleCommentedWorkbook = () =>
  zip({
    '[Content_Types].xml': '<Types></Types>',
    'xl/workbook.xml':
      '<workbook><sheets><sheet name="売上" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': relationships({
      rId1: ['worksheet', 'worksheets/sheet1.xml'],
      rId2: ['person', 'persons/person.xml'],
    }),
    'xl/styles.xml': '<styleSheet></styleSheet>',
    'xl/worksheets/sheet1.xml':
      '<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="2"><c r="A2"><v>2</v></c></row></sheetData><legacyDrawing r:id="rId3"/></worksheet>',
    'xl/worksheets/_rels/sheet1.xml.rels': relationships({
      rId1: ['comments', '../comments/comment1.xml'],
      rId2: ['threadedComment', '../threadedComments/threadedComment1.xml'],
      rId3: ['vmlDrawing', '../drawings/commentsDrawing1.vml'],
    }),
    'xl/drawings/commentsDrawing1.vml': `<xml>${[0, 1]
      .map(
        (row) =>
          `<n1:shape id="_x0000_s${1026 + row}"><n2:ClientData ObjectType="Note"><n2:Row>${row}</n2:Row><n2:Column>0</n2:Column></n2:ClientData></n1:shape>`,
      )
      .join('')}</xml>`,
    'xl/comments/comment1.xml':
      '<comments><authors><author>佐伯</author><author>tc={T1}</author></authors><commentList><comment ref="A1" authorId="0"><text><r><t>佐伯:</t></r><r><t>\n税抜: 要確認</t></r></text></comment><comment ref="A2" authorId="1"><text><t>[スレッド化されたコメント]</t></text></comment></commentList></comments>',
    'xl/threadedComments/threadedComment1.xml':
      '<ThreadedComments><threadedComment ref="A2" personId="{P1}" id="{T1}" done="1"><text>単価は合っていますか</text></threadedComment><threadedComment ref="A2" personId="{P2}" id="{T2}" parentId="{T1}"><text>直しました</text></threadedComment></ThreadedComments>',
    'xl/persons/person.xml':
      '<personList><person displayName="三輪" id="{P1}"/><person displayName="本多" id="{P2}"/></personList>',
  })

export const sampleCommentedSlides = () =>
  zip({
    'ppt/presentation.xml':
      '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': relationships({
      rId1: ['slide', 'slides/slide1.xml'],
      rId2: ['slide', 'slides/slide2.xml'],
      rId3: ['commentAuthors', 'commentAuthors.xml'],
      rId4: ['authors', 'authors.xml'],
    }),
    'ppt/slides/slide1.xml': '<p:sld><a:p><a:r><a:t>日程</a:t></a:r></a:p></p:sld>',
    'ppt/slides/slide2.xml': '<p:sld><a:p><a:r><a:t>費用</a:t></a:r></a:p></p:sld>',
    'ppt/slides/_rels/slide1.xml.rels': relationships({
      rId1: ['comments', '../comments/comment1.xml'],
    }),
    'ppt/slides/_rels/slide2.xml.rels': relationships({
      rId1: ['comments', '../comments/modernComment_1.xml'],
    }),
    'ppt/comments/comment1.xml':
      '<p:cmLst><p:cm authorId="0" idx="1"><p:pos x="1" y="1"/><p:text>13日で確定</p:text></p:cm></p:cmLst>',
    'ppt/comments/modernComment_1.xml':
      '<p188:cmLst><p188:cm id="{C}" authorId="{A}" status="resolved"><p188:replyLst><p188:reply id="{R}" authorId="{B}"><p188:txBody><a:p><a:r><a:t>直しました</a:t></a:r></a:p></p188:txBody></p188:reply></p188:replyLst><p188:txBody><a:p><a:r><a:t>税込に</a:t></a:r></a:p></p188:txBody></p188:cm></p188:cmLst>',
    'ppt/commentAuthors.xml': '<p:cmAuthorLst><p:cmAuthor id="0" name="佐伯"/></p:cmAuthorLst>',
    'ppt/authors.xml':
      '<p188:authorLst><p188:author id="{A}" name="三輪"/><p188:author id="{B}" name="本多"/></p188:authorLst>',
  })

const points = (values: readonly (string | number)[]) =>
  values.map((value, index) => `<c:pt idx="${index}"><c:v>${value}</c:v></c:pt>`).join('')

const sampleChart = `<c:chartSpace><c:chart><c:title><a:p><a:r><a:t>来場者</a:t></a:r></a:p></c:title><c:plotArea>${[
  ['大人', [120, 310]],
  ['子ども', [40, 95]],
]
  .map(
    ([name, values]) =>
      `<c:ser><c:tx><c:strRef><c:f>Sheet1!B1</c:f><c:strCache>${points([String(name)])}</c:strCache></c:strRef></c:tx><c:cat><c:numRef><c:numCache><c:formatCode>m/d</c:formatCode>${points([45000, 45001])}</c:numCache></c:numRef></c:cat><c:val><c:numRef><c:numCache><c:formatCode>General</c:formatCode>${points(Array.isArray(values) ? values : [])}</c:numCache></c:numRef></c:val></c:ser>`,
  )
  .join(
    '',
  )}<c:catAx><c:title><a:p><a:r><a:t>日付</a:t></a:r></a:p></c:title></c:catAx></c:plotArea></c:chart></c:chartSpace>`

export const sampleChartDocument = () =>
  zip({
    'word/document.xml':
      '<w:document><w:body><w:p><w:r><w:t>報告</w:t></w:r></w:p></w:body></w:document>',
    'word/_rels/document.xml.rels': relationships({ rId1: ['chart', 'charts/chart1.xml'] }),
    'word/charts/chart1.xml': sampleChart,
  })

export const sampleChartSlides = () =>
  zip({
    'ppt/presentation.xml':
      '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': relationships({ rId1: ['slide', 'slides/slide1.xml'] }),
    'ppt/slides/slide1.xml': '<p:sld><a:p><a:r><a:t>見込み</a:t></a:r></a:p></p:sld>',
    'ppt/slides/_rels/slide1.xml.rels': relationships({
      rId1: ['chart', '../charts/chart1.xml'],
      rId2: ['diagramData', '../diagrams/data1.xml'],
    }),
    'ppt/charts/chart1.xml': sampleChart,
    'ppt/diagrams/data1.xml':
      '<dgm:dataModel><dgm:pt><dgm:t><a:p><a:r><a:t>受付から案内へ</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:dataModel>',
  })

export const sampleSlides = () =>
  zip({
    'ppt/presentation.xml':
      '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': relationships({
      rId1: ['slide', 'slides/slide1.xml'],
      rId2: ['slide', 'slides/slide2.xml'],
    }),
    'ppt/slides/slide1.xml': '<p:sld show="0"><a:p><a:r><a:t>Second</a:t></a:r></a:p></p:sld>',
    'ppt/slides/slide2.xml': '<p:sld><a:p><a:r><a:t>First &amp; best</a:t></a:r></a:p></p:sld>',
    'ppt/slides/_rels/slide2.xml.rels': relationships({
      rId1: ['notesSlide', '../notesSlides/notesSlide1.xml'],
    }),
    'ppt/notesSlides/notesSlide1.xml':
      '<p:notes><a:p><a:r><a:t>Say hello</a:t></a:r></a:p><a:p><a:fld type="slidenum"><a:t>1</a:t></a:fld></a:p></p:notes>',
  })
