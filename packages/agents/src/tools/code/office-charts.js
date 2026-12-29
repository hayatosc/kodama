import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib'

const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PACKAGE_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006'
const CONTENT = 'application/vnd.openxmlformats-officedocument'
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const COLORS = ['3478C5', 'E08A2E', '4A9D6E', 'C2514E', '7B68B5', '4FA3B8', 'B58B3B', '7F8C99']
const TYPES = ['column', 'bar', 'line', 'pie']
const EMU_PER_PIXEL = 9525

const escapeXml = (value) =>
  String(value).replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
  )
const unescapeXml = (value) =>
  value.replace(/&(?:#x([\da-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (_, hex, dec, name) =>
    name
      ? { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[name.toLowerCase()]
      : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(dec)),
  )
const attribute = (tag, name) => {
  const found = new RegExp(`(?:^|\\s)${name}=(?:"([^"]*)"|'([^']*)')`).exec(tag)
  return found ? unescapeXml(found[1] ?? found[2]) : undefined
}

function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = bytes.length - 22
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--
  if (end < 0) throw new Error('The charts need the bytes of an .xlsx or .docx file')
  const parts = new Map()
  let at = view.getUint32(end + 16, true)
  for (let left = view.getUint16(end + 10, true); left > 0; left--) {
    const method = view.getUint16(at + 10, true)
    const size = view.getUint32(at + 20, true)
    const nameLength = view.getUint16(at + 28, true)
    const local = view.getUint32(at + 42, true)
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength))
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
    const data = bytes.subarray(start, start + size)
    parts.set(name, method === 0 ? data : new Uint8Array(inflateRawSync(data)))
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
  }
  return parts
}

function writeZip(parts) {
  const locals = []
  const entries = []
  let offset = 0
  for (const [name, content] of parts) {
    const data = typeof content === 'string' ? new TextEncoder().encode(content) : content
    const packed = deflateRawSync(data)
    const file = new TextEncoder().encode(name)
    const fields = new DataView(new ArrayBuffer(26))
    fields.setUint16(0, 20, true)
    fields.setUint16(2, 0x0800, true)
    fields.setUint16(4, 8, true)
    fields.setUint16(8, 0x21, true)
    fields.setUint32(10, crc32(data), true)
    fields.setUint32(14, packed.length, true)
    fields.setUint32(18, data.length, true)
    fields.setUint16(22, file.length, true)
    const shared = new Uint8Array(fields.buffer)
    const tail = new DataView(new ArrayBuffer(14))
    tail.setUint32(10, offset, true)
    locals.push(Uint8Array.of(0x50, 0x4b, 3, 4), shared, file, packed)
    entries.push(Uint8Array.of(0x50, 0x4b, 1, 2, 20, 0), shared, new Uint8Array(tail.buffer), file)
    offset += 30 + file.length + packed.length
  }
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, parts.size, true)
  end.setUint16(10, parts.size, true)
  end.setUint32(
    12,
    entries.reduce((sum, part) => sum + part.length, 0),
    true,
  )
  end.setUint32(16, offset, true)
  return new Uint8Array(Buffer.concat([...locals, ...entries, new Uint8Array(end.buffer)]))
}

function openPackage(bytes) {
  const parts = readZip(bytes)
  const text = (name) => {
    const part = parts.get(name)
    return part === undefined || typeof part === 'string' ? part : new TextDecoder().decode(part)
  }
  const relsOf = (name) => name.replace(/([^/]+)$/, '_rels/$1.rels')
  return {
    parts,
    text,
    relsOf,
    free(prefix, suffix) {
      let number = 1
      while (parts.has(`${prefix}${number}${suffix}`)) number++
      return `${prefix}${number}${suffix}`
    },
    declare(tag) {
      const name = '[Content_Types].xml'
      const types = text(name)
      if (!types.includes(tag)) parts.set(name, types.replace(/<\/Types>\s*$/, `${tag}</Types>`))
    },
    targets(name) {
      const rels = text(relsOf(name)) ?? ''
      return new Map(
        [...rels.matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => {
          const target = attribute(tag, 'Target') ?? ''
          return [
            attribute(tag, 'Id'),
            decodeURIComponent(new URL(target, `file:///${name}`).pathname.slice(1)),
          ]
        }),
      )
    },
    remove(name, id, part) {
      const drop = (file, pattern, value) =>
        parts.set(
          file,
          text(file).replace(pattern, (tag) => (attribute(tag, value[0]) === value[1] ? '' : tag)),
        )
      drop(relsOf(name), /<Relationship\b[^>]*\/>/g, ['Id', id])
      drop('[Content_Types].xml', /<Override\b[^>]*\/>/g, ['PartName', `/${part}`])
      parts.delete(part)
      parts.delete(relsOf(part))
    },
    relate(name, type, target) {
      const rels =
        text(relsOf(name)) ?? `${XML}<Relationships xmlns="${PACKAGE_RELS}"></Relationships>`
      let number = 1
      while (rels.includes(`"rIdChart${number}"`)) number++
      const id = `rIdChart${number}`
      const tag = `<Relationship Id="${id}" Type="${OFFICE}/${type}" Target="${target}"/>`
      parts.set(
        relsOf(name),
        rels
          .replace(/<Relationships\b([^>]*)\/>/, '<Relationships$1></Relationships>')
          .replace(/<\/Relationships>\s*$/, `${tag}</Relationships>`),
      )
      return id
    },
  }
}

const solid = (color) => `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>`
const textStyle = (size, bold = 0) =>
  `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size}" b="${bold}"/></a:pPr><a:endParaRPr lang="ja-JP"/></a:p></c:txPr>`
const points = (values) =>
  `<c:ptCount val="${values.length}"/>${values
    .map((value, i) =>
      value === undefined ? '' : `<c:pt idx="${i}"><c:v>${escapeXml(value)}</c:v></c:pt>`,
    )
    .join('')}`

function chartXml({ type, title, labels, series, format }, workbookId) {
  const pie = type === 'pie'
  const line = type === 'line'
  const code = escapeXml(format)
  const shown = (values, percent) =>
    `<c:dLbls><c:numFmt formatCode="${percent ? '0.0%' : code}" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${textStyle(900)}${line ? '<c:dLblPos val="t"/>' : ''}<c:showLegendKey val="0"/><c:showVal val="${values}"/><c:showCatName val="${percent}"/><c:showSerName val="0"/><c:showPercent val="${percent}"/><c:showBubbleSize val="0"/></c:dLbls>`
  const legible = labels.values.length * series.length <= 12
  const all = series
    .map((one, i) => {
      const color = COLORS[i % COLORS.length]
      const look = line
        ? `<c:spPr><a:ln w="28575" cap="rnd">${solid(color)}<a:round/></a:ln></c:spPr><c:marker><c:symbol val="circle"/><c:size val="6"/><c:spPr>${solid(color)}</c:spPr></c:marker>`
        : pie
          ? one.values
              .map(
                (_, n) =>
                  `<c:dPt><c:idx val="${n}"/><c:bubble3D val="0"/><c:spPr>${solid(COLORS[n % COLORS.length])}</c:spPr></c:dPt>`,
              )
              .join('')
          : `<c:spPr>${solid(color)}</c:spPr><c:invertIfNegative val="0"/>`
      return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx>${
        one.nameRef
          ? `<c:strRef><c:f>${escapeXml(one.nameRef)}</c:f><c:strCache>${points([one.name])}</c:strCache></c:strRef>`
          : `<c:v>${escapeXml(one.name)}</c:v>`
      }</c:tx>${look}${pie ? shown(0, 1) : legible ? shown(1, 0) : ''}<c:cat><c:strRef><c:f>${escapeXml(labels.ref)}</c:f><c:strCache>${points(labels.values)}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>${escapeXml(one.ref)}</c:f><c:numCache><c:formatCode>${code}</c:formatCode>${points(one.values)}</c:numCache></c:numRef></c:val>${line ? '<c:smooth val="0"/>' : ''}</c:ser>`
    })
    .join('')
  const horizontal = type === 'bar'
  const axes = pie
    ? ''
    : `<c:catAx><c:axId val="111"/><c:scaling><c:orientation val="${horizontal ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="0"/><c:axPos val="${horizontal ? 'l' : 'b'}"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/><c:spPr><a:ln w="9525">${solid('9AA3AB')}</a:ln></c:spPr>${textStyle(1000)}<c:crossAx val="222"/><c:crosses val="autoZero"/></c:catAx><c:valAx><c:axId val="222"/><c:scaling><c:orientation val="minMax"/>${line ? '' : series.every((one) => one.values.every((value) => value === undefined || value >= 0)) ? '<c:min val="0"/>' : ''}</c:scaling><c:delete val="0"/><c:axPos val="${horizontal ? 'b' : 'l'}"/><c:majorGridlines><c:spPr><a:ln w="6350">${solid('DDE2E6')}</a:ln></c:spPr></c:majorGridlines><c:numFmt formatCode="${code}" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr>${textStyle(900)}<c:crossAx val="111"/><c:crosses val="${horizontal ? 'max' : 'autoZero'}"/><c:crossBetween val="between"/></c:valAx>`
  const plot = pie
    ? `<c:pieChart><c:varyColors val="1"/>${all}<c:firstSliceAng val="0"/></c:pieChart>`
    : line
      ? `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${all}<c:marker val="1"/><c:axId val="111"/><c:axId val="222"/></c:lineChart>`
      : `<c:barChart><c:barDir val="${horizontal ? 'bar' : 'col'}"/><c:grouping val="clustered"/><c:varyColors val="0"/>${all}<c:gapWidth val="60"/><c:axId val="111"/><c:axId val="222"/></c:barChart>`
  const heading = title
    ? `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1300" b="1"/></a:pPr><a:r><a:rPr lang="ja-JP" sz="1300" b="1"/><a:t>${escapeXml(title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>`
    : '<c:autoTitleDeleted val="1"/>'
  return `${XML}<c:chartSpace xmlns:c="${DRAWING}/chart" xmlns:a="${DRAWING}/main" xmlns:r="${OFFICE}"><c:roundedCorners val="0"/><c:chart>${heading}<c:plotArea><c:layout/>${plot}${axes}</c:plotArea>${
    series.length > 1 && !pie
      ? '<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>'
      : ''
  }<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart><c:spPr>${solid('FFFFFF')}<a:ln><a:noFill/></a:ln></c:spPr>${workbookId ? `<c:externalData r:id="${workbookId}"><c:autoUpdate val="0"/></c:externalData>` : ''}</c:chartSpace>`
}

function checked(chart) {
  const { type = 'column', series } = chart
  if (!TYPES.includes(type)) throw new Error(`Chart type must be one of ${TYPES.join(', ')}`)
  if (!Array.isArray(series) || series.length === 0) throw new Error('A chart needs series')
  if (type === 'pie' && series.length > 1) throw new Error('A pie chart takes one series')
  return { ...chart, type }
}

const formatFor = (chart, series) =>
  chart.format ??
  (series.some((one) => one.values.some((value) => value !== undefined && !Number.isInteger(value)))
    ? 'General'
    : '#,##0')

const graphicFrame = (id) =>
  `<a:graphic xmlns:a="${DRAWING}/main"><a:graphicData uri="${DRAWING}/chart"><c:chart xmlns:c="${DRAWING}/chart" xmlns:r="${OFFICE}" r:id="${id}"/></a:graphicData></a:graphic>`

function addChartPart(office, folder, xml) {
  const path = office.free(`${folder}/charts/chart`, '.xml')
  office.parts.set(path, xml)
  office.declare(`<Override PartName="/${path}" ContentType="${CONTENT}.drawingml.chart+xml"/>`)
  return path
}

const columnNumber = (letters) =>
  [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0)
const columnLetters = (number) =>
  number === 0
    ? ''
    : columnLetters(Math.floor((number - 1) / 26)) + String.fromCharCode(65 + ((number - 1) % 26))

function cellsOf(range) {
  const found = /^\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?$/.exec(String(range))
  if (!found) throw new Error(`Write a cell range such as B2:B6, not ${range}`)
  const [, left, top, right = left, bottom = top] = found
  const [c1, c2, r1, r2] = [columnNumber(left), columnNumber(right), Number(top), Number(bottom)]
  if (c2 < c1 || r2 < r1 || (c1 !== c2 && r1 !== r2) || c2 - c1 + r2 - r1 > 5000)
    throw new Error(`${range} must be one row or one column`)
  const cells = []
  for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) cells.push(columnLetters(c) + r)
  return { cells, absolute: `$${left}$${top}:$${right}$${bottom}` }
}

function sheetReader(office, sheetPath) {
  const plain = (xml) =>
    [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)]
      .map(([, value]) => unescapeXml(value))
      .join('')
  const shared = [
    ...(office.text('xl/sharedStrings.xml') ?? '').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g),
  ].map(([, xml]) => plain(xml))
  const cells = new Map()
  for (const [, tag, body = ''] of office
    .text(sheetPath)
    .matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const type = attribute(tag, 't')
    const stored = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1]
    cells.set(attribute(tag, 'r'), {
      formula: /<f\b/.test(body),
      number: type === undefined || type === 'n',
      value:
        type === 's'
          ? shared[Number(stored)]
          : type === 'inlineStr'
            ? plain(body)
            : stored === undefined
              ? undefined
              : unescapeXml(stored),
    })
  }
  return cells
}

function existingDrawing(office, sheetPath) {
  const tag = /<drawing\b[^>]*>/.exec(office.text(sheetPath))?.[0]
  return tag && office.targets(sheetPath).get(attribute(tag, 'r:id'))
}

/** A chart beside its table is wider than a page, and would be cut in two when printed. */
function fitToPageWidth(xml) {
  if (/<(?:sheetPr|pageSetup)\b/.test(xml)) return xml
  const later =
    /<(?:headerFooter|rowBreaks|colBreaks|customProperties|cellWatches|ignoredErrors|smartTags|drawing|legacyDrawing|legacyDrawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b|<\/worksheet>/
  return xml
    .replace(
      /<worksheet\b[^>]*>/,
      (start) => `${start}<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>`,
    )
    .replace(later, (next) => `<pageSetup paperSize="9" fitToWidth="1" fitToHeight="0"/>${next}`)
}

function drawingOf(office, sheetPath) {
  const existing = existingDrawing(office, sheetPath)
  if (existing) return existing
  const path = office.free('xl/drawings/drawing', '.xml')
  office.parts.set(path, `${XML}<xdr:wsDr xmlns:xdr="${DRAWING}/spreadsheetDrawing"></xdr:wsDr>`)
  office.declare(`<Override PartName="/${path}" ContentType="${CONTENT}.drawing+xml"/>`)
  attachDrawing(office, sheetPath, path)
  return path
}

function attachDrawing(office, sheetPath, path) {
  const id = office.relate(sheetPath, 'drawing', `/${path}`)
  const tag = `<drawing xmlns:r="${OFFICE}" r:id="${id}"/>`
  const later =
    /<(?:legacyDrawing|legacyDrawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b|<\/worksheet>/
  office.parts.set(
    sheetPath,
    fitToPageWidth(office.text(sheetPath)).replace(later, (next) => tag + next),
  )
}

function sheetsOf(office) {
  const workbook = office.text('xl/workbook.xml')
  if (!workbook) throw new Error('addExcelCharts needs the bytes of an .xlsx file')
  const targets = office.targets('xl/workbook.xml')
  return new Map(
    [...workbook.matchAll(/<sheet\b[^>]*>/g)].map(([tag]) => [
      attribute(tag, 'name'),
      targets.get(attribute(tag, 'r:id')),
    ]),
  )
}

function copyPart(from, to, path, copied = new Map()) {
  const done = copied.get(path)
  if (done) return done
  const [, prefix, suffix] = /^(.*?)\d*(\.\w+)$/.exec(path) ?? [undefined, path, '']
  const next = to.free(prefix, suffix)
  copied.set(path, next)
  to.parts.set(next, from.parts.get(path))
  const types = [...from.text('[Content_Types].xml').matchAll(/<(?:Override|Default)\b[^>]*>/g)]
  const type = (name, value) =>
    types
      .map(([tag]) => tag)
      .filter((tag) => attribute(tag, name)?.toLowerCase() === value.toLowerCase())
      .map((tag) => attribute(tag, 'ContentType'))[0]
  const found = type('PartName', `/${path}`) ?? type('Extension', suffix.slice(1))
  to.declare(`<Override PartName="/${escapeXml(next)}" ContentType="${escapeXml(found)}"/>`)
  const rels = from.text(from.relsOf(path))
  if (rels === undefined) return next
  const targets = from.targets(path)
  to.parts.set(
    to.relsOf(next),
    rels.replace(/<Relationship\b[^>]*>/g, (tag) => {
      const target = targets.get(attribute(tag, 'Id'))
      if (attribute(tag, 'TargetMode') === 'External' || !from.parts.has(target)) return tag
      const path = copyPart(from, to, target, copied)
      return tag.replace(/(\sTarget=)(?:"[^"]*"|'[^']*')/, (_, name) => `${name}"/${path}"`)
    }),
  )
  return next
}

/** Sheets whose charts the program removed on purpose. */
const cleared = new Set()

function keepDrawings(office, sheets, original) {
  const from = openPackage(new Uint8Array(original))
  for (const [name, path] of sheetsOf(from)) {
    const sheetPath = sheets.get(name)
    const drawing = from.parts.has(path) && existingDrawing(from, path)
    if (!drawing || !sheetPath || existingDrawing(office, sheetPath)) continue
    attachDrawing(office, sheetPath, copyPart(from, office, drawing))
  }
}

function drawnParts(office, sheetPath) {
  const drawing = office.parts.has(sheetPath) && existingDrawing(office, sheetPath)
  if (!drawing) return []
  return [...office.targets(drawing).values()]
    .filter((path) => office.parts.has(path))
    .map((path) => Buffer.from(office.parts.get(path)).toString('base64'))
}

/** Files that do not open are reported elsewhere. */
function openWorkbook(file) {
  if (!/\.xlsx$/i.test(file?.filename) || !(file.bytes instanceof Uint8Array)) return undefined
  try {
    const office = openPackage(file.bytes)
    return { filename: file.filename, office, sheets: sheetsOf(office) }
  } catch {
    return undefined
  }
}

/** The xlsx package leaves out charts and images without an error when it writes a workbook. */
export function refuseLostDrawings(inputs, outputs) {
  const books = (files) => files.map(openWorkbook).filter((book) => book !== undefined)
  const made = books(outputs)
  if (made.length === 0) return
  for (const input of books(inputs)) {
    const drawn = [...input.sheets]
      .map(([name, path]) => [name, drawnParts(input.office, path)])
      .filter(([name, parts]) => parts.length > 0 && !cleared.has(name))
    for (const output of made) {
      for (const [name, parts] of drawn) {
        if (!output.sheets.has(name)) continue
        const left = new Set(drawnParts(output.office, output.sheets.get(name)))
        if (parts.some((part) => !left.has(part)))
          throw new Error(
            `The charts or images of sheet ${name} in ${input.filename} are missing from ${output.filename}, because the xlsx package drops them. Keep them with addExcelCharts(bytes, charts, { keep: file.bytes }), where file is the input and charts may be []. Only if the user asked to remove them, pass { remove: [${JSON.stringify(name)}] }.`,
          )
      }
    }
  }
}

function removeCharts(office, sheetPath) {
  const drawing = existingDrawing(office, sheetPath)
  if (!drawing) return
  const targets = office.targets(drawing)
  const xml = office.text(drawing)
  const anchors = [
    ...xml.matchAll(/<((?:[\w.-]+:)?(?:twoCell|oneCell|absolute)Anchor)\b[\s\S]*?<\/\1>/g),
  ].map(([anchor]) => anchor)
  if (anchors.length === 0) return
  const others = anchors.filter((anchor) => {
    const chart = /<(?:[\w.-]+:)?chart\b[^>]*>/.exec(anchor)?.[0]
    if (chart)
      office.remove(drawing, attribute(chart, 'r:id'), targets.get(attribute(chart, 'r:id')))
    return !chart
  })
  const last = anchors.at(-1)
  const kept = [
    xml.slice(0, xml.indexOf(anchors[0])),
    ...others,
    xml.slice(xml.lastIndexOf(last) + last.length),
  ].join('')
  office.parts.set(drawing, kept)
}

/**
 * Adds native charts to the bytes of a workbook. Each chart reads the named cells, so it follows
 * later edits. `keep` takes the workbook that the bytes were made from and brings its drawings over.
 */
export async function addExcelCharts(bytes, charts, { replace = false, remove = [], keep } = {}) {
  const office = openPackage(new Uint8Array(bytes))
  const sheets = sheetsOf(office)
  if (keep) keepDrawings(office, sheets, keep)
  const named = charts.map((chart) => chart?.sheet ?? [...sheets.keys()][0])
  for (const sheet of new Set([...remove, ...(replace ? named : [])])) {
    cleared.add(sheet)
    if (office.parts.has(sheets.get(sheet))) removeCharts(office, sheets.get(sheet))
  }
  for (const chart of charts.map(checked)) {
    const sheet = chart.sheet ?? [...sheets.keys()][0]
    const sheetPath = sheets.get(sheet)
    if (!sheetPath || !office.parts.has(sheetPath))
      throw new Error(`No sheet named ${sheet}: ${[...sheets.keys()].join(', ')}`)
    const cells = sheetReader(office, sheetPath)
    const quoted = `'${sheet.replaceAll("'", "''")}'!`
    const labelRange = cellsOf(chart.labels)
    const labels = {
      ref: quoted + labelRange.absolute,
      values: labelRange.cells.map((cell) => cells.get(cell)?.value ?? ''),
    }
    const series = chart.series.map((one) => {
      const range = cellsOf(one.values)
      if (range.cells.length !== labels.values.length)
        throw new Error(`${one.values} and ${chart.labels} must have the same number of cells`)
      return {
        name: one.name ?? '',
        ref: quoted + range.absolute,
        values: range.cells.map((name) => {
          const cell = cells.get(name)
          if (cell?.number && cell.value !== undefined) return Number(cell.value)
          if (cell?.formula) return undefined
          throw new Error(`Cell ${name} of sheet ${sheet} has no number`)
        }),
      }
    })
    const path = addChartPart(
      office,
      'xl',
      chartXml({ ...chart, labels, series, format: formatFor(chart, series) }),
    )
    office.parts.set(sheetPath, fitToPageWidth(office.text(sheetPath)))
    const drawing = drawingOf(office, sheetPath)
    const id = office.relate(drawing, 'chart', `/${path}`)
    const from = /^([A-Z]{1,3})(\d+)$/.exec(chart.at ?? 'E2')
    if (!from) throw new Error('at must be a cell such as E2')
    const xml = office.text(drawing)
    const number =
      Math.max(
        1,
        ...[...xml.matchAll(/cNvPr\b[^>]*?\sid="(\d+)"/g)].map(([, used]) => Number(used)),
      ) + 1
    const { width = 600, height = 340 } = chart
    const anchor = `<xdr:oneCellAnchor xmlns:xdr="${DRAWING}/spreadsheetDrawing" xmlns:a="${DRAWING}/main"><xdr:from><xdr:col>${columnNumber(from[1]) - 1}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${Number(from[2]) - 1}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="${Math.round(width * EMU_PER_PIXEL)}" cy="${Math.round(height * EMU_PER_PIXEL)}"/><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${number}" name="Chart ${number}" descr="${escapeXml(chart.title ?? '')}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>${graphicFrame(id)}</xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor>`
    office.parts.set(
      drawing,
      xml.replace(/<\/(?:[\w.-]+:)?wsDr>\s*$/, (end) => anchor + end),
    )
  }
  return writeZip(office.parts)
}

function dataWorkbook(labels, series) {
  const text = (ref, value) =>
    `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`
  const header = series.map((one, i) => text(`${columnLetters(i + 2)}1`, one.name)).join('')
  const rows = labels
    .map(
      (label, r) =>
        `<row r="${r + 2}">${text(`A${r + 2}`, label)}${series
          .map((one, i) => `<c r="${columnLetters(i + 2)}${r + 2}"><v>${one.values[r]}</v></c>`)
          .join('')}</row>`,
    )
    .join('')
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  return writeZip(
    new Map([
      [
        '[Content_Types].xml',
        `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CONTENT}.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${CONTENT}.spreadsheetml.worksheet+xml"/></Types>`,
      ],
      [
        '_rels/.rels',
        `${XML}<Relationships xmlns="${PACKAGE_RELS}"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      ],
      [
        'xl/workbook.xml',
        `${XML}<workbook xmlns="${main}" xmlns:r="${OFFICE}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ],
      [
        'xl/_rels/workbook.xml.rels',
        `${XML}<Relationships xmlns="${PACKAGE_RELS}"><Relationship Id="rId1" Type="${OFFICE}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      ],
      [
        'xl/worksheets/sheet1.xml',
        `${XML}<worksheet xmlns="${main}"><sheetData><row r="1">${header}</row>${rows}</sheetData></worksheet>`,
      ],
    ]),
  )
}

/** Replaces each placeholder text in a Word file with a native chart that keeps its own data. */
export async function addWordCharts(bytes, charts) {
  const office = openPackage(new Uint8Array(bytes))
  const main = 'word/document.xml'
  if (!office.parts.has(main)) throw new Error('addWordCharts needs the bytes of a .docx file')
  for (const [index, chart] of charts.map(checked).entries()) {
    const { placeholder, labels, width = 600, height = 340 } = chart
    if (!Array.isArray(labels) || labels.length === 0) throw new Error('A chart needs labels')
    const series = chart.series.map((one, i) => {
      if (
        !Array.isArray(one.values) ||
        one.values.length !== labels.length ||
        !one.values.every(Number.isFinite)
      )
        throw new Error('Each series needs one number for each label')
      const column = columnLetters(i + 2)
      return {
        name: one.name ?? '',
        nameRef: `Sheet1!$${column}$1`,
        ref: `Sheet1!$${column}$2:$${column}$${labels.length + 1}`,
        values: one.values,
      }
    })
    const run = [...office.text(main).matchAll(/<w:r\b[^>]*>(?:(?!<\/w:r>)[\s\S])*<\/w:r>/g)].find(
      ([xml]) => placeholder && xml.includes(`>${escapeXml(placeholder)}<`),
    )
    if (!run) throw new Error(`No paragraph with only the text ${placeholder}`)
    const workbook = office.free('word/embeddings/Microsoft_Excel_Sheet', '.xlsx')
    office.parts.set(workbook, dataWorkbook(labels, series))
    office.declare(`<Default Extension="xlsx" ContentType="${CONTENT}.spreadsheetml.sheet"/>`)
    const path = addChartPart(office, 'word', '')
    const workbookId = office.relate(path, 'package', `/${workbook}`)
    office.parts.set(
      path,
      chartXml(
        {
          ...chart,
          labels: { ref: `Sheet1!$A$2:$A$${labels.length + 1}`, values: labels },
          series,
          format: formatFor(chart, series),
        },
        workbookId,
      ),
    )
    const id = office.relate(main, 'chart', `/${path}`)
    const drawing = `<w:r><w:drawing><wp:inline xmlns:wp="${DRAWING}/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${Math.round(width * EMU_PER_PIXEL)}" cy="${Math.round(height * EMU_PER_PIXEL)}"/><wp:docPr id="${9001 + index}" name="Chart ${index + 1}" descr="${escapeXml(chart.title ?? '')}"/><wp:cNvGraphicFramePr/>${graphicFrame(id)}</wp:inline></w:drawing></w:r>`
    office.parts.set(
      main,
      office.text(main).replace(run[0], () => drawing),
    )
  }
  return writeZip(office.parts)
}
