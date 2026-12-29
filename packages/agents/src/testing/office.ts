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
