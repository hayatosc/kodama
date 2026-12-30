import { addComments, deleteComments, noteCell, SHAPE } from 'excel-comments'
import {
  columnLetters,
  columnNumber,
  deleted,
  evaluate,
  inserted,
  matcher,
  moveFormula,
  moveRange,
  quoteSheet,
  renameInFormula,
  shiftFormula,
  storedFormula,
} from 'excel-formulas'
import { namesIn, newRotaDays, planRota, rotaColumns, rotaGrid, weekdayOf } from 'excel-rota'
import { addDropdown, addRule, isTotalRow, sortMove, tableOf } from 'excel-rules'
import {
  attribute,
  CONTENT,
  escapeXml,
  OFFICE,
  openPackage,
  PACKAGE_RELS,
  sheetsOf,
  unescapeXml,
  writeZip,
  XML,
} from 'office-package'

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const WORKBOOK = 'xl/workbook.xml'
const STYLES = 'xl/styles.xml'
const TYPES = 'http://schemas.openxmlformats.org/package/2006/content-types'
const DAY_MS = 86_400_000
const DATE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/
const HEADER_FORMAT = { bold: true, fill: 'DCE6F1', border: true }
const PORTRAIT_WIDTH = 100
const FONT = '<font><sz val="11"/><name val="游ゴシック"/></font>'

const emptyWorkbook = () =>
  writeZip(
    new Map([
      [
        '[Content_Types].xml',
        `${XML}<Types xmlns="${TYPES}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/${WORKBOOK}" ContentType="${CONTENT}.spreadsheetml.sheet.main+xml"/><Override PartName="/${STYLES}" ContentType="${CONTENT}.spreadsheetml.styles+xml"/></Types>`,
      ],
      [
        '_rels/.rels',
        `${XML}<Relationships xmlns="${PACKAGE_RELS}"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="${WORKBOOK}"/></Relationships>`,
      ],
      [
        WORKBOOK,
        `${XML}<workbook xmlns="${MAIN}" xmlns:r="${OFFICE}"><sheets></sheets></workbook>`,
      ],
      [
        'xl/_rels/workbook.xml.rels',
        `${XML}<Relationships xmlns="${PACKAGE_RELS}"><Relationship Id="rId1" Type="${OFFICE}/styles" Target="styles.xml"/></Relationships>`,
      ],
      [
        STYLES,
        `${XML}<styleSheet xmlns="${MAIN}"><fonts>${FONT}</fonts><fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
      ],
    ]),
  )

const cellAt = (name) => {
  const found = /^([A-Z]{1,3})([1-9]\d*)$/.exec(name)
  if (!found) throw new Error(`Write a cell such as B2, not ${name}`)
  return { column: columnNumber(found[1]), row: Number(found[2]) }
}
function cellsIn(range, lastRow) {
  const open = /^[A-Z]{1,3}([1-9]\d*)?:[A-Z]{1,3}$/.test(range)
  const [from, to = from] = range
    .split(':')
    .map((end, i) => cellAt(/\d$/.test(end) || !open ? end : `${end}${i === 0 ? 1 : lastRow}`))
  if (open && to.row < from.row) return []
  if (to.row < from.row || to.column < from.column || to.row - from.row > 100_000)
    throw new Error(`Write a range such as A2:D6, not ${range}`)
  const cells = []
  for (let row = from.row; row <= to.row; row++)
    for (let column = from.column; column <= to.column; column++) cells.push({ row, column })
  return cells
}
const without = (attributes, names) =>
  attributes.replace(new RegExp(`\\s(?:${names})=(?:"[^"]*"|'[^']*')`, 'g'), '')
const plainText = (xml) =>
  [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)]
    .map(([, value]) => unescapeXml(value))
    .join('')

const isLight = (rgb) =>
  [0.299, 0.587, 0.114].reduce(
    (sum, share, i) => sum + share * parseInt(rgb.slice(i * 2, i * 2 + 2), 16),
    0,
  ) > 140

/** The index of a style made from another one, so that a format changes only what it names. */
function styleBook(office) {
  let xml = office.text(STYLES)
  if (!xml) throw new Error('This workbook has no styles and cannot be changed')
  const items = (name, item) => {
    const body = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`).exec(xml)?.[1] ?? ''
    return body.match(new RegExp(`<${item}\\b[^>]*?(?:/>|>[\\s\\S]*?</${item}>)`, 'g')) ?? []
  }
  const parts = {
    fonts: items('fonts', 'font'),
    fills: items('fills', 'fill'),
    borders: items('borders', 'border'),
    cellXfs: items('cellXfs', 'xf'),
    numFmts: items('numFmts', 'numFmt'),
  }
  const add = (name, item) => {
    const known = parts[name].indexOf(item)
    return known >= 0 ? known : parts[name].push(item) - 1
  }
  const codes = new Map(
    parts.numFmts.map((tag) => [Number(attribute(tag, 'numFmtId')), attribute(tag, 'formatCode')]),
  )
  const numberFormat = (code) => {
    for (const [id, known] of codes) if (known === code) return id
    const id = Math.max(163, ...codes.keys()) + 1
    codes.set(id, code)
    parts.numFmts.push(`<numFmt numFmtId="${id}" formatCode="${escapeXml(code)}"/>`)
    return id
  }
  const color = (value) => {
    const found = /^#?([\dA-Fa-f]{6})$/.exec(value)
    if (!found) throw new Error(`Write a color as 1F4E79, not ${value}`)
    return `FF${found[1].toUpperCase()}`
  }
  const font = (base, { bold, italic, color: tone, size }) => {
    const kept = (name) =>
      new RegExp(`<${name}\\b[^>]*?(?:/>|>[\\s\\S]*?</${name}>)`).exec(base)?.[0] ?? ''
    const flag = (name, value) => (value === undefined ? kept(name) : value ? `<${name}/>` : '')
    return `<font>${flag('b', bold)}${flag('i', italic)}${kept('strike')}${size ? `<sz val="${Number(size)}"/>` : kept('sz')}${tone ? `<color rgb="${color(tone)}"/>` : kept('color')}${kept('u')}${kept('vertAlign')}${kept('name')}${kept('family')}${kept('charset')}${kept('scheme')}</font>`
  }
  const side = (name) => `<${name} style="thin"><color rgb="FFBFBFBF"/></${name}>`
  const KNOWN = [
    'bold',
    'italic',
    'color',
    'size',
    'fill',
    'numberFormat',
    'align',
    'wrap',
    'border',
  ]
  const isDate = (style) => {
    const id = Number(attribute(parts.cellXfs[style] ?? '', 'numFmtId'))
    const code = codes.get(id)
    return code
      ? /[ymd]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''))
      : (id >= 14 && id <= 17) || id === 22 || (id >= 27 && id <= 36) || (id >= 50 && id <= 58)
  }
  const rules = items('dxfs', 'dxf')
  return {
    isDate,
    rule({ fill, color: tone, bold, italic, ...unknown } = {}) {
      const [wrong] = Object.keys(unknown)
      if (wrong || (!fill && !tone && !bold && !italic))
        throw new Error('The format of a rule takes fill, color, bold and italic')
      const look = `${bold ? '<b/>' : ''}${italic ? '<i/>' : ''}${tone ? `<color rgb="${color(tone)}"/>` : ''}`
      const made = `<dxf>${look && `<font>${look}</font>`}${fill ? `<fill><patternFill patternType="solid"><fgColor rgb="${color(fill)}"/><bgColor rgb="${color(fill)}"/></patternFill></fill>` : ''}</dxf>`
      const known = rules.indexOf(made)
      return known >= 0 ? known : rules.push(made) - 1
    },
    with(base, given) {
      const format = typeof given === 'string' ? { numberFormat: given } : { ...given }
      const unknown = Object.keys(format).find((key) => !KNOWN.includes(key))
      if (unknown) throw new Error(`No format named ${unknown}: ${KNOWN.join(', ')}`)
      const xf = parts.cellXfs[base] ?? '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>'
      const { fill, numberFormat: code, align, wrap, border } = format
      if (fill && !format.color) {
        const tone = /<color\b[^>]*\srgb="..([\dA-Fa-f]{6})"/.exec(
          parts.fonts[Number(attribute(xf, 'fontId') ?? 0)] ?? '',
        )?.[1]
        if (isLight(color(fill).slice(2)) === isLight(tone ?? '000000'))
          format.color = isLight(color(fill).slice(2)) ? '000000' : 'FFFFFF'
      }
      const changed = {
        numFmtId: code === undefined ? undefined : numberFormat(code),
        fontId: ['bold', 'italic', 'color', 'size'].some((key) => key in format)
          ? add('fonts', font(parts.fonts[Number(attribute(xf, 'fontId') ?? 0)] ?? FONT, format))
          : undefined,
        fillId: fill
          ? add(
              'fills',
              `<fill><patternFill patternType="solid"><fgColor rgb="${color(fill)}"/><bgColor indexed="64"/></patternFill></fill>`,
            )
          : undefined,
        borderId: border
          ? add(
              'borders',
              `<border>${['left', 'right', 'top', 'bottom'].map(side).join('')}<diagonal/></border>`,
            )
          : undefined,
      }
      const applied = {
        numFmtId: 'applyNumberFormat',
        fontId: 'applyFont',
        fillId: 'applyFill',
        borderId: 'applyBorder',
      }
      let attributes = /^<xf\b([^>]*?)\/?>/.exec(xf)[1]
      for (const [name, value] of Object.entries(changed)) {
        if (value === undefined) continue
        attributes = `${without(attributes, `${name}|${applied[name]}`)} ${name}="${value}" ${applied[name]}="1"`
      }
      let alignment = /<alignment\b([^>]*?)\/?>/.exec(xf)?.[1] ?? ''
      if (align) alignment = `${without(alignment, 'horizontal')} horizontal="${escapeXml(align)}"`
      if (wrap !== undefined)
        alignment = `${without(alignment, 'wrapText|vertical')} vertical="top" wrapText="${wrap ? 1 : 0}"`
      const protection = /<protection\b[^>]*\/>/.exec(xf)?.[0] ?? ''
      if (align || wrap !== undefined)
        attributes = `${without(attributes, 'applyAlignment')} applyAlignment="1"`
      const inner = `${alignment.trim() ? `<alignment ${alignment.trim()}/>` : ''}${protection}`
      return add('cellXfs', `<xf ${attributes.trim()}${inner ? `>${inner}</xf>` : '/>'}`)
    },
    save() {
      for (const [name, list] of Object.entries(parts)) {
        if (list.length === 0) continue
        const section = `<${name} count="${list.length}">${list.join('')}</${name}>`
        const found = new RegExp(`<${name}\\b[^>]*?(?:/>|>[\\s\\S]*?</${name}>)`)
        xml = found.test(xml)
          ? xml.replace(found, () => section)
          : xml.replace(/<styleSheet\b[^>]*>/, (start) => start + section)
      }
      if (rules.length > 0) {
        const section = `<dxfs count="${rules.length}">${rules.join('')}</dxfs>`
        const found = /<dxfs\b[^>]*?(?:\/>|>[\s\S]*?<\/dxfs>)/
        xml = found.test(xml)
          ? xml.replace(found, () => section)
          : xml.replace(/<(?:tableStyles|colors|extLst)\b|<\/styleSheet>/, (next) => section + next)
      }
      office.parts.set(STYLES, xml)
    },
  }
}

function readSheet(office, path, shared) {
  const xml = office.text(path)
  const data = /<sheetData\b[^>]*?(?:\/>|>([\s\S]*?)<\/sheetData>)/.exec(xml)
  if (!data) throw new Error('This workbook has a sheet that cannot be changed')
  const rows = new Map()
  const masters = new Map()
  let lastRow = 0
  for (const [, rowTag, body = ''] of (data[1] ?? '').matchAll(
    /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g,
  )) {
    const row = Number(attribute(rowTag, 'r') ?? lastRow + 1)
    lastRow = row
    const cells = new Map()
    let lastColumn = 0
    for (const [, tag, inner = ''] of body.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const name = attribute(tag, 'r')
      const column = name ? cellAt(name).column : lastColumn + 1
      lastColumn = column
      cells.set(column, readCell(tag, inner, row, column, shared, masters))
    }
    rows.set(row, { attributes: without(rowTag, 'r|spans'), cells })
  }
  return {
    path,
    rows,
    head: xml.slice(0, data.index),
    tail: xml.slice(data.index + data[0].length),
  }
}

function readCell(tag, inner, row, column, shared, masters) {
  const type = attribute(tag, 't')
  const cell = {
    style: Number(attribute(tag, 's') ?? 0),
    attributes: without(tag, 'r|s|t'),
    type,
    body: inner,
  }
  const found = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/.exec(inner)
  if (found && attribute(found[1], 't') !== 'dataTable') {
    const id = attribute(found[1], 't') === 'shared' ? attribute(found[1], 'si') : undefined
    const text = unescapeXml(found[2] ?? '')
    if (id !== undefined && text) masters.set(id, { text, row, column })
    const master = masters.get(id)
    cell.formula =
      text || !master ? text : shiftFormula(master.text, row - master.row, column - master.column)
    cell.array = attribute(found[1], 't') === 'array' ? attribute(found[1], 'ref') : undefined
    return cell
  }
  const stored = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1]
  cell.value =
    type === 's'
      ? shared[Number(stored)]
      : type === 'inlineStr'
        ? plainText(inner)
        : stored === undefined
          ? undefined
          : type === 'str' || type === 'e'
            ? unescapeXml(stored)
            : type === 'b'
              ? stored === '1'
              : Number(stored)
  return cell
}

const valueBody = (value) =>
  typeof value === 'number'
    ? { type: undefined, body: `<v>${value}</v>` }
    : typeof value === 'boolean'
      ? { type: 'b', body: `<v>${value ? 1 : 0}</v>` }
      : {
          type: 'inlineStr',
          body: `<is><t xml:space="preserve">${escapeXml(value)}</t></is>`,
        }

function writeCell(cell, row, column) {
  let { type, body } = cell
  if (cell.formula !== undefined) {
    const { value } = cell
    type = typeof value === 'string' ? 'str' : typeof value === 'boolean' ? 'b' : undefined
    const stored = typeof value === 'boolean' ? Number(value) : value
    body = `<f${cell.array ? ` t="array" ref="${cell.array}"` : ''}>${escapeXml(storedFormula(cell.formula))}</f>${stored === undefined ? '' : `<v>${escapeXml(stored)}</v>`}`
  }
  const start = `<c r="${columnLetters(column)}${row}"${cell.style ? ` s="${cell.style}"` : ''}${type ? ` t="${type}"` : ''}${cell.attributes}`
  return body ? `${start}>${body}</c>` : `${start}/>`
}

const inOrder = (map) => [...map].sort(([a], [b]) => a - b)

function sheetXml({ head, rows, tail }) {
  const data = inOrder(rows)
    .map(
      ([number, { attributes, cells }]) =>
        `<row r="${number}"${attributes}>${inOrder(cells)
          .map(([column, cell]) => writeCell(cell, number, column))
          .join('')}</row>`,
    )
    .join('')
  const columns = [...rows.values()].flatMap(({ cells }) => [...cells.keys()])
  const [bottom, right] = [Math.max(1, ...rows.keys()), columns.reduce((a, b) => Math.max(a, b), 1)]
  const dimension = `<dimension ref="A1:${columnLetters(right)}${bottom}"/>`
  return `${head.replace(/<dimension\b[^>]*\/>/, dimension)}<sheetData>${data}</sheetData>${tail}`
}

function moveKeys(map, move) {
  const entries = [...map]
  map.clear()
  for (const [key, value] of entries) {
    const moved = move.map(key, key)
    if (moved) map.set(moved[0], value)
  }
}

const mapAttribute = (tag, name, change) => {
  const value = attribute(tag, name)
  if (value === undefined) return tag
  const next = change(value)
  return next === undefined
    ? ''
    : tag.replace(
        new RegExp(`(\\s${name}=)(?:"[^"]*"|'[^']*')`),
        (_, start) => `${start}"${escapeXml(next)}"`,
      )
}

/** Moves everything that names cells, as a spreadsheet program does. */
function moveCells(book, sheet, move) {
  const { office } = book
  const isRow = move.axis === 'row'
  if (isRow) moveKeys(sheet.rows, move)
  else for (const { cells } of sheet.rows.values()) moveKeys(cells, move)
  const range = (value) => moveRange(value, move)
  const ranges = (value) =>
    value
      .split(/\s+/)
      .map(range)
      .filter((one) => one !== undefined)
      .join(' ') || undefined
  const follow = (formula, home) => moveFormula(formula, home, sheet.name, move)
  if (move.sorts) book.eachCellFormula(follow)
  else book.eachFormula(follow)
  for (const { cells } of sheet.rows.values())
    for (const cell of cells.values()) if (cell.array) cell.array = range(cell.array) ?? cell.array
  const drop = (pattern, name, change) => {
    sheet.tail = sheet.tail.replace(pattern, (block) => {
      const start = /^<[^>]*>/.exec(block)[0]
      const next = mapAttribute(start, name, change)
      return next === '' ? '' : next + block.slice(start.length)
    })
  }
  if (!move.sorts) {
    drop(/<conditionalFormatting\b[\s\S]*?<\/conditionalFormatting>/g, 'sqref', ranges)
    drop(/<dataValidation\b[^>]*?(?:\/>|>[\s\S]*?<\/dataValidation>)/g, 'sqref', ranges)
  }
  drop(/<autoFilter\b[^>]*?(?:\/>|>[\s\S]*?<\/autoFilter>)/g, 'ref', range)
  drop(/<hyperlink\b[^>]*\/>/g, 'ref', range)
  drop(/<mergeCell\b[^>]*\/>/g, 'ref', (value) => moveRange(value, move, false))
  sheet.tail = sheet.tail
    .replace(/<(mergeCells|dataValidations|hyperlinks)\b[^>]*>\s*<\/\1>/g, '')
    .replace(/(<(?:mergeCells|dataValidations)\b[^>]*?)\scount="\d+"/g, '$1')
    .replace(
      /(<xm:sqref>)([^<]*)(<\/xm:sqref>)/g,
      (_, a, value, b) => a + (ranges(value) ?? 'A1') + b,
    )
  if (!isRow)
    sheet.head = sheet.head.replace(/<cols>([\s\S]*?)<\/cols>/, (_, body) => {
      const cols = body.replace(/<col\b[^>]*\/>/g, (tag) => {
        const moved = move.map(Number(attribute(tag, 'min')), Number(attribute(tag, 'max')), true)
        return moved
          ? mapAttribute(
              mapAttribute(tag, 'min', () => moved[0]),
              'max',
              () => moved[1],
            )
          : ''
      })
      return cols ? `<cols>${cols}</cols>` : ''
    })
  const at = (zeroBased) => {
    const place = Number(zeroBased) + 1
    return (move.map(place, place)?.[0] ?? place) - 1
  }
  for (const part of office.targets(sheet.path).values()) {
    const xml = office.text(part)
    if (xml === undefined || (move.sorts && /\/drawings\/[^/]*\.xml$/.test(part))) continue
    if (/\/tables\//.test(part))
      office.parts.set(
        part,
        xml.replace(/<(?:table|autoFilter)\b[^>]*>/g, (tag) =>
          mapAttribute(tag, 'ref', (value) => range(value) ?? value),
        ),
      )
    else if (/comments?[^/]*\.xml$/i.test(part))
      office.parts.set(
        part,
        xml.replace(/<(comment|threadedComment)\b[^>]*>[\s\S]*?<\/\1>/g, (block) => {
          const start = /^<[^>]*>/.exec(block)[0]
          const next = mapAttribute(start, 'ref', range)
          return next === '' ? '' : next + block.slice(start.length)
        }),
      )
    else if (/\.vml$/i.test(part)) {
      const name = isRow ? 'Row' : 'Column'
      office.parts.set(
        part,
        xml
          .replace(SHAPE, (shape) => {
            const cell = noteCell(shape)?.[move.axis]
            return cell !== undefined && !move.map(cell, cell) ? '' : shape
          })
          .replace(
            new RegExp(`(<(?:\\w+:)?${name}>)(\\d+)(</(?:\\w+:)?${name}>)`, 'g'),
            (_, a, value, b) => a + at(value) + b,
          ),
      )
    } else if (/\/drawings\//.test(part)) {
      const name = isRow ? 'row' : 'col'
      office.parts.set(
        part,
        xml.replace(
          new RegExp(`(<(?:\\w+:)?${name}>)(\\d+)(</(?:\\w+:)?${name}>)`, 'g'),
          (_, a, value, b) => a + at(value) + b,
        ),
      )
    }
  }
}

function openBook(bytes) {
  const office = openPackage(bytes)
  const styles = styleBook(office)
  const shared = [
    ...(office.text('xl/sharedStrings.xml') ?? '').matchAll(
      /<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g,
    ),
  ].map(([, xml = '']) => plainText(xml))
  const sheets = []
  for (const [name, path] of sheetsOf(office))
    if (/\/worksheets\//.test(path) && office.parts.has(path))
      sheets.push({ name, ...readSheet(office, path, shared) })
  const inTags = (xml, pattern, change) =>
    xml.replace(pattern, (_, start, formula, end) =>
      formula ? start + escapeXml(change(unescapeXml(formula))) + end : start + formula + end,
    )
  return {
    office,
    styles,
    sheets,
    find(name) {
      return sheets.find((sheet) => sheet.name === name)
    },
    eachCellFormula(change) {
      for (const sheet of sheets)
        for (const { cells } of sheet.rows.values())
          for (const cell of cells.values())
            if (cell.formula !== undefined) cell.formula = change(cell.formula, sheet.name)
    },
    eachFormula(change) {
      this.eachCellFormula(change)
      for (const sheet of sheets) {
        sheet.tail = inTags(
          sheet.tail,
          /(<(?:formula[12]?|xm:f)>)([^<]*)(<\/(?:formula[12]?|xm:f)>)/g,
          (formula) => change(formula, sheet.name),
        )
      }
      for (const [part, content] of office.parts) {
        if (part === WORKBOOK)
          office.parts.set(
            part,
            inTags(
              office.text(part),
              /(<definedName\b[^>]*>)([^<]*)(<\/definedName>)/g,
              (formula) => change(formula, undefined),
            ),
          )
        else if (/\/charts\/chart[^/]*\.xml$/.test(part) && content)
          office.parts.set(
            part,
            inTags(office.text(part), /(<(?:\w+:)?f>)([^<]*)(<\/(?:\w+:)?f>)/g, (formula) =>
              change(formula, undefined),
            ),
          )
      }
    },
  }
}

function setCell(book, sheet, { row, column }, value, style) {
  if (value !== null && typeof value === 'object' && !(value instanceof Date))
    throw new Error('A cell takes text, a number, true or false, a formula such as =A1*2, or null')
  let line = sheet.rows.get(row)
  if (!line) sheet.rows.set(row, (line = { attributes: '', cells: new Map() }))
  const cell = { attributes: '', body: '', style: style ?? line.cells.get(column)?.style ?? 0 }
  line.cells.set(column, cell)
  if (value === null || value === undefined || value === '') return
  if (typeof value === 'string' && /^=./.test(value)) {
    cell.formula = value.slice(1)
    cell.written = `${columnLetters(column)}${row}`
    return
  }
  const date = value instanceof Date ? [value.toISOString().slice(0, 10)] : [value]
  const found = typeof date[0] === 'string' ? DATE.exec(date[0]) : null
  if (found) {
    const [, year, month, day] = found.map(Number)
    const time = Date.UTC(year, month - 1, day)
    const real = new Date(time).getUTCDate() === day && year > 1900
    if (real) {
      cell.value = Math.round(time / DAY_MS) + 25_569
      if (!book.styles.isDate(cell.style))
        cell.style = book.styles.with(cell.style, {
          numberFormat: date[0].includes('/') ? 'yyyy/mm/dd' : 'yyyy-mm-dd',
        })
    }
  }
  cell.value ??= date[0]
  Object.assign(cell, valueBody(cell.value))
}

function setAttributes(head, name, before, xml) {
  const found = new RegExp(`<${name}\\b[^>]*?(?:/>|>[\\s\\S]*?</${name}>)`)
  return found.test(head)
    ? head.replace(found, () => xml)
    : head.replace(before, (next) => xml + next)
}

function setWidths(sheet, widths) {
  const known = new Map()
  for (const [tag] of (/<cols>([\s\S]*?)<\/cols>/.exec(sheet.head)?.[1] ?? '').matchAll(
    /<col\b[^>]*\/>/g,
  ))
    for (
      let column = Number(attribute(tag, 'min'));
      column <= Math.min(Number(attribute(tag, 'max')), 16_384);
      column++
    )
      known.set(column, without(tag.slice(4, -2), 'min|max'))
  for (const [letters, width] of Object.entries(widths))
    known.set(
      columnNumber(letters),
      `${without(known.get(columnNumber(letters)) ?? '', 'width|customWidth')} width="${Number(width)}" customWidth="1"`,
    )
  const cols = inOrder(known)
    .map(([column, rest]) => `<col min="${column}" max="${column}"${rest}/>`)
    .join('')
  sheet.head = setAttributes(sheet.head, 'cols', /$/, `<cols>${cols}</cols>`)
}

function freezeRows(sheet, count) {
  const pane = count
    ? `<pane ySplit="${count}" topLeftCell="A${count + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A${count + 1}" sqref="A${count + 1}"/>`
    : ''
  const view = /<sheetView\b([^>]*?)(?:\/>|>[\s\S]*?<\/sheetView>)/
  if (view.test(sheet.head))
    sheet.head = sheet.head.replace(view, (_, rest) => `<sheetView${rest}>${pane}</sheetView>`)
  else
    sheet.head = sheet.head.replace(
      /<sheetFormatPr\b|<cols>|$/,
      (next) => `<sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews>${next}`,
    )
}

const shownWidth = (value) =>
  Array.from(typeof value === 'number' ? value.toLocaleString('en-US') : String(value)).reduce(
    (sum, letter) => sum + (letter > '\u02ff' ? 2 : 1),
    0,
  )

function repeatWhenPrinted(office, sheet, row, index) {
  const title = `<definedName name="_xlnm.Print_Titles" localSheetId="${index}">${escapeXml(quoteSheet(sheet))}$${row}:$${row}</definedName>`
  const workbook = office.text(WORKBOOK)
  office.parts.set(
    WORKBOOK,
    workbook.includes('</definedNames>')
      ? workbook.replace('</definedNames>', () => `${title}</definedNames>`)
      : workbook.replace(
          /<\/sheets>(?:\s*<(functionGroups|externalReferences)\b[\s\S]*?<\/\1>)*/,
          (before) => `${before}<definedNames>${title}</definedNames>`,
        ),
  )
}

/** Runs last, when the widths of the columns are known. */
function fitPrint(sheet) {
  const total = [...sheet.head.matchAll(/<col\b[^>]*>/g)].reduce(
    (sum, [tag]) => sum + Number(attribute(tag, 'width') ?? 0),
    0,
  )
  const orientation = total > PORTRAIT_WIDTH ? ' orientation="landscape"' : ''
  sheet.head = sheet.head.replace(
    /<worksheet\b[^>]*>/,
    (start) => `${start}<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>`,
  )
  sheet.tail = sheet.tail.replace(
    '</worksheet>',
    `<pageSetup paperSize="9" fitToWidth="1" fitToHeight="0"${orientation}/></worksheet>`,
  )
}

function addSheet(book, name, { rows, headerRow = 1 }) {
  if (typeof name !== 'string' || !name || name.length > 31 || /[[\]:*?/\\]/.test(name))
    throw new Error('A sheet name has 1 to 31 characters and none of [ ] : * ? / \\')
  const { office } = book
  const path = office.free('xl/worksheets/sheet', '.xml')
  office.parts.set(path, '')
  office.declare(
    `<Override PartName="/${path}" ContentType="${CONTENT}.spreadsheetml.worksheet+xml"/>`,
  )
  const id = office.relate(WORKBOOK, 'worksheet', `/${path}`)
  const workbook = office.text(WORKBOOK)
  const used = [...workbook.matchAll(/<sheet\b[^>]*>/g)].map(([tag]) =>
    Number(attribute(tag, 'sheetId')),
  )
  const tag = `<sheet xmlns:r="${OFFICE}" name="${escapeXml(name)}" sheetId="${Math.max(0, ...used) + 1}" r:id="${id}"/>`
  office.parts.set(
    WORKBOOK,
    workbook.replace('</sheets>', () => `${tag}</sheets>`),
  )
  const sheet = {
    name,
    path,
    rows: new Map(),
    head: `${XML}<worksheet xmlns="${MAIN}" xmlns:r="${OFFICE}"><dimension ref="A1"/><sheetFormatPr defaultRowHeight="18"/>`,
    tail: '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>',
  }
  book.sheets.push(sheet)
  const widths = []
  const width = headerRow > 0 ? (rows[headerRow - 1]?.length ?? 0) : 0
  const body = book.styles.with(0, { border: true })
  for (const [r, given] of rows.entries()) {
    const table = r + 1 >= headerRow && given.length > 0
    const values = table
      ? Array.from({ length: Math.max(given.length, width) }, (_, c) => given[c])
      : given
    for (const [c, value] of values.entries()) {
      const header = r + 1 === headerRow && value !== null && value !== undefined && value !== ''
      const style = header
        ? book.styles.with(0, HEADER_FORMAT)
        : table && c < width
          ? body
          : undefined
      setCell(book, sheet, { row: r + 1, column: c + 1 }, value, style)
      const formula = typeof value === 'string' && value.startsWith('=')
      if (r + 1 >= headerRow)
        widths[c] = Math.max(widths[c] ?? 8, formula ? 12 : shownWidth(value ?? '') + 3)
    }
  }
  setWidths(
    sheet,
    Object.fromEntries(widths.map((width, c) => [columnLetters(c + 1), Math.min(width, 50)])),
  )
  if (headerRow > 0 && rows.length > headerRow) freezeRows(sheet, headerRow)
  if (headerRow > 0) repeatWhenPrinted(office, name, headerRow, used.length)
  return sheet
}

function addRows(book, sheet, rows, after) {
  if (!Number.isInteger(after) || after < 0) throw new Error('after must be a row number')
  const last = Math.max(0, ...sheet.rows.keys())
  if (after > last)
    throw new Error(`after is ${after}, but the last row of ${sheet.name} is ${last}`)
  const first = Math.min(...sheet.rows.keys())
  moveCells(book, sheet, inserted('row', after, rows.length))
  const from =
    after > first || !sheet.rows.has(after + rows.length + 1) ? after : after + rows.length + 1
  const template = sheet.rows.get(from)
  for (const [i, values] of rows.entries()) {
    const row = after + 1 + i
    const cells = new Map()
    sheet.rows.set(row, { attributes: without(template?.attributes ?? '', 'hidden'), cells })
    const columns = new Set([...(template?.cells.keys() ?? []), ...values.map((_, c) => c + 1)])
    for (const column of columns) {
      const model = template?.cells.get(column)
      const given = values[column - 1]
      const continued =
        (given === undefined || given === null) && model?.formula !== undefined
          ? `=${shiftFormula(model.formula, row - from, 0)}`
          : given
      setCell(book, sheet, { row, column }, continued, model?.style)
    }
  }
}

const notes = []

/** What the changes did, for the result of the code, whose author otherwise only assumes it. */
export function withNotes(result) {
  const changes = notes.splice(0)
  if (changes.length === 0) return result
  const named = result !== null && typeof result === 'object' && !Array.isArray(result)
  return { ...(named ? result : result === undefined ? {} : { result }), changes }
}

function addColumns(book, sheet, columns, afterColumn) {
  const last = Math.max(0, ...[...sheet.rows.values()].flatMap(({ cells }) => [...cells.keys()]))
  const after = afterColumn === undefined ? last : columnNumber(afterColumn)
  if (!(after <= last))
    throw new Error(
      `afterColumn is ${afterColumn}, but the last column of ${sheet.name} is ${columnLetters(last)}. Leave it out to add on the right`,
    )
  moveCells(book, sheet, inserted('column', after, columns.length))
  const rows = new Set(
    [...sheet.rows].flatMap(([row, { cells }]) => (cells.has(after) ? [row] : [])),
  )
  for (const [i, values] of columns.entries()) {
    const last = values.at(-1)
    const continues = typeof last === 'string' && /^=./.test(last)
    const filled = []
    for (const row of new Set([...values.map((_, r) => r + 1), ...rows])) {
      const goesOn = continues && row > values.length && !isTotalRow(sheet, row)
      if (goesOn) filled.push(row)
      const value = goesOn
        ? `=${shiftFormula(last.slice(1), row - values.length, 0)}`
        : values[row - 1]
      const model = sheet.rows.get(row)?.cells.get(after)
      const plain = model && book.styles.isDate(model.style) && typeof value === 'number'
      const style = plain
        ? book.styles.with(model.style, { numberFormat: 'General' })
        : model?.style
      setCell(book, sheet, { row, column: after + 1 + i }, value, style)
    }
    if (filled.length > 0)
      notes.push({
        column: columnLetters(after + 1 + i),
        formulaContinuedToRow: Math.max(...filled),
      })
  }
}

const MOST_REPLACED = 8
const FEWEST_DATES = 10

const dateText = (serial) => new Date((serial - 25_569) * DAY_MS).toISOString().slice(0, 10)

const shownValue = (book, cell) =>
  typeof cell?.value === 'number' && book.styles.isDate(cell.style)
    ? dateText(cell.value)
    : (cell?.value ?? '')

const textAt = (sheet, row, column) => String(sheet.rows.get(row)?.cells.get(column)?.value ?? '')

/** The table with a row per date in which people take turns, if the sheet has one. */
function rotaOf(book, sheet) {
  const last = Math.max(0, ...[...sheet.rows.values()].flatMap(({ cells }) => [...cells.keys()]))
  const days = [...sheet.rows]
    .flatMap(([row, { cells }]) => {
      const cell = [...cells.values()].find(
        ({ value, style }) => typeof value === 'number' && book.styles.isDate(style),
      )
      if (!cell) return []
      const names = Array.from({ length: last }, (_, i) => namesIn(textAt(sheet, row, i + 1)))
      return [{ row, date: dateText(cell.value), cells: names }]
    })
    .sort((a, b) => a.date.localeCompare(b.date))
  const found = rotaColumns(days)
  if (found.length === 0) return undefined
  const above = Math.min(...days.map(({ row }) => row)) - 1
  const shifts = found.map((i) => textAt(sheet, above, i + 1) || columnLetters(i + 1))
  const kept = days.map((day) => ({ ...day, cells: found.map((i) => day.cells[i]) }))
  return {
    shifts,
    days: kept,
    leave: {},
    owns: ({ row, column }) => found.includes(column - 1) && days.some((day) => day.row === row),
    put: (filled) =>
      filled.flatMap(({ date, cells }, i) =>
        cells.flatMap((names, shift) => {
          const before = kept[i].cells[shift]
          if (names.length === before.length && names.every((name) => before.includes(name)))
            return []
          const [from, to] = [before, names].map((one) => one.join('、') || '休み')
          setCell(book, sheet, { row: kept[i].row, column: found[shift] + 1 }, to)
          return [`${date}${shifts.length > 1 ? ` ${shifts[shift]}` : ''}: ${from} → ${to}`]
        }),
      ),
  }
}

/** The table with a row per person and a column per date, if the sheet has one. */
function gridOf(book, sheet) {
  const rows = new Map(
    inOrder(sheet.rows).map(([row, { cells }]) => [
      row,
      new Map(inOrder(cells).map(([column, cell]) => [column, String(shownValue(book, cell))])),
    ]),
  )
  const titles = [...rows.values()].slice(0, 3).flatMap((cells) => [...cells.values()])
  const grid = rotaGrid(rows, [sheet.name, ...titles].join(' '))
  if (!grid) return undefined
  const { people, shifts, days, rest, leave } = grid
  const nameColumn = [...rows.get(people[0].row)].find(([, text]) => text === people[0].name)[0]
  const markOf = (cells, name) => shifts.filter((_, shift) => cells[shift].includes(name)).join('')
  return {
    shifts,
    days,
    leave,
    owns: ({ row, column }) =>
      people.some((person) => person.row === row) && days.some((day) => day.column === column),
    put: (filled, names) => {
      const last = Math.max(...people.map(({ row }) => row))
      const added = names.filter((name) => !people.some((person) => person.name === name))
      if (added.length > 0)
        addRows(
          book,
          sheet,
          added.map((name) => [...Array(nameColumn - 1).fill(null), name]),
          last,
        )
      const rowOf = new Map([
        ...people.map(({ name, row }) => [name, row]),
        ...added.map((name, i) => [name, last + 1 + i]),
      ])
      const changed = filled.flatMap(({ date, cells }, i) =>
        [...rowOf].flatMap(([name, row]) => {
          const [from, to] = [markOf(days[i].cells, name), markOf(cells, name)]
          const isNew = added.includes(name)
          if (from === to && !isNew) return []
          setCell(book, sheet, { row, column: days[i].column }, to || rest)
          return from === to ? [] : [`${date} ${name}: ${from || '休み'} → ${to || '休み'}`]
        }),
      )
      const gone = people.filter(({ name }) => !names.includes(name)).map(({ row }) => row)
      for (const row of gone.sort((a, b) => b - a)) moveCells(book, sheet, deleted('row', row))
      return changed
    },
  }
}

const anyRota = (book, sheet) => rotaOf(book, sheet) ?? gridOf(book, sheet)

let holidayOf = () => undefined

export function useHolidays(named) {
  holidayOf = named
}

/** A rota with free weekends usually has free holidays too, which its author tends to forget. */
function refuseWrongRota(book, sheet, worksOnHolidays) {
  const rota = rotaOf(book, sheet)
  if (!rota) return
  const working = rota.days.filter(({ cells }) => cells.flat().length > 0)
  const twice = working.flatMap(({ date, cells }) => {
    const names = cells.flat()
    const name = names.find((one, i) => names.indexOf(one) !== i)
    return name ? [`${name} works twice on ${date}`] : []
  })
  if (twice.length > 0)
    throw new Error(
      `Nothing was saved: ${twice.slice(0, 5).join('; ')}. Make the sheet with rota: { from, to, shifts, people, absent } instead of rows, and it fills the days itself`,
    )
  if (worksOnHolidays || working.some(({ date }) => new Date(date).getUTCDay() % 6 === 0)) return
  const holidays = working.flatMap(({ row, date }) =>
    holidayOf(date) ? [`${date} (${holidayOf(date)}, row ${row})`] : [],
  )
  if (holidays.length > 0)
    throw new Error(
      `Nothing was saved: people work on national holidays of Japan: ${holidays.join(', ')}. Make these days off like the weekends, name them in the table and tell the user, or, when the user wants work on them or is not in Japan, add worksOnHolidays: true to this change`,
    )
}

/** Authors who pick the cells themselves take the wrong row or forget a condition. */
function refuseRotaCells(book, sheet, change) {
  if (change.rows || Object.keys(change.set ?? {}).length === 0) return
  const rota = anyRota(book, sheet)
  const name = Object.keys(change.set).find((one) => rota?.owns(cellAt(one)))
  if (name)
    throw new Error(
      `Nothing was saved: ${name} belongs to a rota. Leave its people out of set and give rota: { absent: { "佐藤": ["2027-01-18", "2027-01-19"] } }, with everybody who cannot work on a date by all that the user has said so far. It fills the days again under the conditions of the rota and changes as few as it can. To name who works on a date, add assign: { "2027-01-20": ${rota.shifts.length > 1 ? `{ "${rota.shifts[0]}": "田中" }` : '"田中"'} }`,
    )
}

function fillRota(book, sheet, given) {
  const rota = anyRota(book, sheet)
  if (!rota)
    throw new Error(
      `${sheet.name} has no table in which people take turns, with a row or column per date. Make a new rota with from, to, shifts, people and closed, or use set`,
    )
  const absent = { ...given.absent }
  for (const [name, dates] of Object.entries(rota.leave))
    if (dates.length > 0) absent[name] = [...dates, ...[absent[name] ?? []].flat()]
  const { days, turns, conditions } = planRota(rota.days, rota.shifts, {
    ...given,
    ...(given.absent && { absent }),
  })
  const changed = rota.put(days, Object.keys(turns))
  notes.push({
    rota: changed.length > 0 ? 'changed' : 'already met everything, so nothing changed',
    changed,
    turns,
    conditions,
  })
}

const CLOSED_FILL = 'F2F2F2'

/** The rows of a new rota, also for documents other than workbooks. */
export function makeRota(rota) {
  const { shifts = ['担当'], people } = rota
  if (!Array.isArray(people) || people.length === 0) throw new Error('A new rota needs people')
  const days = newRotaDays({ ...rota, shifts }, holidayOf)
  const { days: filled, turns, conditions } = planRota(days, shifts, { absent: {}, ...rota })
  return {
    rows: [
      ['日付', '曜日', ...shifts, '備考'],
      ...filled.map(({ date, cells }, i) => [
        date,
        weekdayOf(date),
        ...cells.map((names) => (days[i].isClosed ? '休み' : names.join('、'))),
        days[i].holiday ?? '',
      ]),
    ],
    closedRows: days.flatMap(({ isClosed }, i) => (isClosed ? [i + 1] : [])),
    turns,
    conditions,
  }
}

/** The usual form of a shift table in Japan: a row per person with a mark for each date. */
function newGrid({ rota, format, widths, ...change }) {
  const { rows, closedRows, turns, conditions } = makeRota(rota)
  const [, , ...columns] = rows[0].slice(0, -1)
  const short = columns.map((shift) => shift.slice(0, 1))
  const marks = rota.shifts ? (new Set(short).size === short.length ? short : columns) : ['○']
  const days = rows.slice(1)
  const end = columnLetters(days.length + 1)
  const people = Object.keys(turns)
  const all = `A1:${columnLetters(days.length + 1 + marks.length)}${people.length + 2}`
  notes.push({ rota: 'made', turns, conditions, daysOff: closedRows.length, marks })
  return {
    ...change,
    worksOnHolidays: true,
    rows: [
      ['名前', ...days.map(([date]) => date), ...marks],
      ['曜日', ...days.map(([date, weekday]) => (holidayOf(date) ? '祝' : weekday))],
      ...people.map((name, i) => [
        name,
        ...days.map((day) => {
          const shift = columns.findIndex((_, one) => namesIn(day[one + 2]).includes(name))
          return shift < 0 ? '休' : marks[shift]
        }),
        ...marks.map((mark) => `=COUNTIF(B${i + 3}:${end}${i + 3},"${mark}")`),
      ]),
    ],
    format: {
      [all]: { align: 'center' },
      [`B1:${end}1`]: { numberFormat: 'd' },
      ...Object.fromEntries(
        closedRows.map((i) => {
          const column = columnLetters(i + 1)
          return [`${column}2:${column}${people.length + 2}`, { fill: CLOSED_FILL }]
        }),
      ),
      ...format,
    },
    widths: {
      A: 12,
      ...Object.fromEntries(
        Array.from({ length: days.length + marks.length }, (_, i) => [columnLetters(i + 2), 4.5]),
      ),
      ...widths,
    },
  }
}

function newRota({ rota, format, widths, ...change }) {
  const { rows, closedRows, turns, conditions } = makeRota(rota)
  const last = columnLetters(rows[0].length)
  const closed = closedRows.map((row) => [`A${row + 1}:${last}${row + 1}`, { fill: CLOSED_FILL }])
  notes.push({ rota: 'made', turns, conditions, daysOff: closed.length })
  return {
    ...change,
    worksOnHolidays: true,
    rows,
    format: { ...Object.fromEntries(closed), ...format },
    widths: { A: 14, B: 8, [last]: 18, ...widths },
  }
}

/** Shows what was overwritten between its neighbours, which the author may not have looked at. */
function tellReplaced(book, sheet, before) {
  const replaced = [...before].filter(([name, was]) => {
    const { row, column } = cellAt(name)
    return was !== '' && was !== shownValue(book, sheet.rows.get(row)?.cells.get(column))
  })
  if (replaced.length === 0) return
  const rows = new Set()
  for (const [name] of replaced.slice(0, MOST_REPLACED)) {
    const { row } = cellAt(name)
    for (const near of [row - 1, row, row + 1]) if (sheet.rows.has(near)) rows.add(near)
  }
  notes.push({
    replaced: Object.fromEntries(replaced.slice(0, MOST_REPLACED)),
    rowsNow: Object.fromEntries(
      [...rows]
        .sort((a, b) => a - b)
        .map((row) => [
          row,
          inOrder(sheet.rows.get(row).cells).map(([, cell]) => shownValue(book, cell)),
        ]),
    ),
  })
}

const WEEKDAYS = '土日月火水木金'

/** Programs that read a date in one time zone and its weekday in another are off by a day. */
function refuseWrongWeekdays(book, sheet) {
  for (const [row, { cells }] of sheet.rows)
    for (const [column, cell] of cells) {
      if (typeof cell.value !== 'number' || !book.styles.isDate(cell.style)) continue
      const given = /^[(（]?([日月火水木金土])(?:曜日?)?[)）]?$/.exec(
        cells.get(column + 1)?.value,
      )?.[1]
      const right = WEEKDAYS[Math.floor(cell.value) % 7]
      if (given && given !== right)
        throw new Error(
          `${dateText(cell.value)} in row ${row} is ${right}, not ${given}. Read the weekday from new Date(date + 'T00:00:00Z').getUTCDay(), and correct everything that follows from it, such as days off`,
        )
    }
}

/** Tells the gaps of a table with a row per date, which are easy to miss in the program. */
function tellMissingDates(book, sheet) {
  const cells = [...sheet.rows.values()].map((row) => row.cells.get(1))
  const dates = new Set(
    cells.flatMap((cell) =>
      typeof cell?.value === 'number' && book.styles.isDate(cell.style) ? [cell.value] : [],
    ),
  )
  const [first, last] = [Math.min(...dates), Math.max(...dates)]
  const span = last - first + 1
  if (dates.size < FEWEST_DATES || dates.size === span || dates.size < span / 2) return
  const missing = {}
  for (let date = first; date <= last; date++) {
    if (dates.has(date)) continue
    const day = WEEKDAYS[date % 7]
    ;(missing[day] ??= []).push(dateText(date))
  }
  notes.push({ rowsFrom: dateText(first), to: dateText(last), datesWithoutRow: missing })
}

function sortRows(book, sheet, given) {
  calculate(book)
  const move = sortMove(sheet, given)
  moveCells(book, sheet, move)
  const { left, right } = tableOf(sheet)
  const shown = (row) =>
    Array.from({ length: right - left + 1 }, (_, i) => {
      const cell = sheet.rows.get(row)?.cells.get(left + i)
      return cell?.value ?? ''
    })
  const [from, to] = move.rows
  notes.push({ sorted: `rows ${from} to ${to}`, first: shown(from), last: shown(to) })
}

function renameSheet(book, sheet, name) {
  if (book.find(name)) throw new Error(`There is already a sheet named ${name}`)
  book.eachFormula((formula) => renameInFormula(formula, sheet.name, name))
  book.office.parts.set(
    WORKBOOK,
    book.office
      .text(WORKBOOK)
      .replace(/<sheet\b[^>]*>/g, (tag) =>
        attribute(tag, 'name') === sheet.name ? mapAttribute(tag, 'name', () => name) : tag,
      ),
  )
  sheet.name = name
}

function deleteSheet(book, sheet) {
  if (book.sheets.length === 1) throw new Error('A workbook needs at least one sheet')
  const { office } = book
  const tags = office.text(WORKBOOK).match(/<sheet\b[^>]*>/g)
  const index = tags.findIndex((tag) => attribute(tag, 'name') === sheet.name)
  const quoted = quoteSheet(sheet.name)
  book.sheets.splice(book.sheets.indexOf(sheet), 1)
  book.eachFormula((formula) =>
    renameInFormula(formula, sheet.name, sheet.name).replaceAll(quoted, '#REF!'),
  )
  office.parts.set(
    WORKBOOK,
    office
      .text(WORKBOOK)
      .replace(tags[index], '')
      .replace(/<definedName\b[^>]*>[^<]*<\/definedName>/g, (block) => {
        const local = attribute(/^<[^>]*>/.exec(block)[0], 'localSheetId')
        if (local === undefined || Number(local) < index) return block
        return Number(local) === index
          ? ''
          : block.replace(/localSheetId="\d+"/, `localSheetId="${Number(local) - 1}"`)
      })
      .replace(/\s(?:activeTab|firstSheet)="\d+"/g, ''),
  )
  office.remove(WORKBOOK, attribute(tags[index], 'r:id'), sheet.path)
}

function calculate(book) {
  const pending = new Set()
  const circular = new Set()
  const views = new Map()
  const view = (name) => {
    const sheet = book.find(name)
    if (!sheet) return undefined
    if (!views.has(name))
      views.set(name, {
        lastRow: Math.max(1, ...sheet.rows.keys()),
        lastColumn: [...sheet.rows.values()].reduce(
          (last, { cells }) => [...cells.keys()].reduce((a, b) => Math.max(a, b), last),
          1,
        ),
        value: (row, column) => {
          const cell = sheet.rows.get(row)?.cells.get(column)
          if (cell?.formula === undefined) return cell?.value
          resolve(cell, name)
          if (cell.value === undefined) throw new Error('unsupported')
          return cell.value
        },
      })
    return views.get(name)
  }
  const done = new Set()
  function resolve(cell, home) {
    if (done.has(cell)) return
    if (pending.has(cell)) {
      for (const one of pending) if (one.written) circular.add(one)
      throw new Error('unsupported')
    }
    pending.add(cell)
    cell.value = cell.array ? undefined : evaluate(cell.formula, home, view)
    pending.delete(cell)
    done.add(cell)
  }
  for (const sheet of book.sheets)
    for (const { cells } of sheet.rows.values())
      for (const cell of cells.values()) if (cell.formula !== undefined) resolve(cell, sheet.name)
  const [wrong] = circular
  if (wrong)
    throw new Error(
      `The formula =${wrong.formula} written to ${wrong.written} depends on its own cell. Check the row numbers: they count the rows added before it`,
    )
}

function save(book) {
  const { office } = book
  calculate(book)
  tellTotals(book)
  for (const sheet of book.sheets) office.parts.set(sheet.path, sheetXml(sheet))
  book.styles.save()
  for (const [id, part] of office.targets(WORKBOOK))
    if (part.endsWith('calcChain.xml')) office.remove(WORKBOOK, id, part)
  const calc = '<calcPr calcId="191029" fullCalcOnLoad="1"/>'
  const later =
    /<(?:oleSize|customWorkbookViews|pivotCaches|smartTagPr|smartTagTypes|webPublishing|fileRecoveryPr|webPublishObjects|extLst)\b|<\/workbook>/
  const workbook = office.text(WORKBOOK)
  office.parts.set(
    WORKBOOK,
    /<calcPr\b/.test(workbook)
      ? workbook.replace(/<calcPr\b[^>]*?(?:\/>|>\s*<\/calcPr>)/, calc)
      : workbook.replace(later, (next) => calc + next),
  )
  return writeZip(office.parts)
}

const MOST_TOTALS = 12

/** The author answers with these, and would otherwise add the values up without code. */
function tellTotals(book) {
  const totals = book.sheets.flatMap((sheet) =>
    inOrder(sheet.rows)
      .filter(
        ([row, { cells }]) =>
          [...cells.values()].some(({ formula }) => formula !== undefined) &&
          isTotalRow(sheet, row),
      )
      .map(([row, { cells }]) => ({
        total: `${sheet.name} row ${row}`,
        cells: Object.fromEntries(
          inOrder(cells)
            .filter(([, { value, formula }]) => value !== undefined || formula !== undefined)
            .map(([column, { value, formula }]) => [columnLetters(column), value ?? `=${formula}`]),
        ),
      })),
  )
  notes.push(...totals.slice(0, MOST_TOTALS))
}

const TOTAL = /^(?:SUM|SUBTOTAL|AGGREGATE|AVERAGE|COUNTA?|MIN|MAX)\([^()]*\)$/

/** Rows whose cells meet every condition. A total of the column is not one of its values. */
function rowsWhere(book, sheet, where) {
  const conditions = Object.entries(where ?? {}).map(([letters, criterion]) => {
    if (!/^[A-Z]{1,3}$/.test(letters) || /[*?~]/.test(String(criterion)))
      throw new Error('where takes columns and conditions such as { D: ">10000", B: "佐伯" }')
    return [columnNumber(letters), matcher(criterion)]
  })
  if (conditions.length === 0) throw new Error('where needs a condition such as { D: ">10000" }')
  calculate(book)
  const found = inOrder(sheet.rows).flatMap(([row, { cells }]) =>
    conditions.every(([column, test]) => {
      const cell = cells.get(column)
      return !TOTAL.test(cell?.formula ?? '') && test(cell?.value)
    })
      ? [row]
      : [],
  )
  if (found.length === 0)
    throw new Error(`No row of ${sheet.name} has ${JSON.stringify(where)}. Nothing was changed`)
  return found
}

const STRUCTURE = [
  'rows',
  'addRows',
  'addColumns',
  'deleteRows',
  'deleteColumns',
  'sort',
  'deleteSheet',
]
const OPTIONS = [
  'rota',
  'worksOnHolidays',
  'sheet',
  'headerRow',
  'after',
  'afterColumn',
  'set',
  'copyFormat',
  'format',
  'formatRows',
  'widths',
  'freezeRows',
  'merge',
  'comments',
  'deleteComments',
  'dropdowns',
  'rules',
  'renameTo',
]

function apply(book, given) {
  const change = given.rota?.from
    ? given.rota.rowPer === 'person'
      ? newGrid(given)
      : newRota(given)
    : given
  const unknown = Object.keys(change).find((key) => ![...STRUCTURE, ...OPTIONS].includes(key))
  if (unknown)
    throw new Error(`No change named ${unknown}: ${[...STRUCTURE, ...OPTIONS].join(', ')}`)
  if (STRUCTURE.filter((key) => key in change).length > 1)
    throw new Error(`Put each of ${STRUCTURE.join(', ')} in a change of its own`)
  const list = (key) => {
    const value = change[key]
    if (!Array.isArray(value) || (/^(?:rows|add)/.test(key) && !value.every(Array.isArray)))
      throw new Error(`${key} must be an array${/^(?:rows|add)/.test(key) ? ' of arrays' : ''}`)
    return value
  }
  let sheet = book.find(change.sheet)
  if (change.rows) {
    if (sheet) throw new Error(`There is already a sheet named ${change.sheet}: use set or addRows`)
    list('rows')
    sheet = addSheet(book, change.sheet, change)
  }
  if (!sheet)
    throw new Error(
      `No sheet named ${change.sheet}: ${book.sheets.map(({ name }) => name).join(', ')}. To make one, give its rows`,
    )
  if (change.deleteSheet) return deleteSheet(book, sheet)
  const descending = (values) => [...new Set(values)].sort((a, b) => b - a)
  if (change.deleteRows)
    for (const row of descending(
      Array.isArray(change.deleteRows)
        ? change.deleteRows
        : rowsWhere(book, sheet, change.deleteRows),
    ))
      moveCells(book, sheet, deleted('row', row))
  if (change.deleteColumns)
    for (const column of descending(list('deleteColumns').map(columnNumber)))
      moveCells(book, sheet, deleted('column', column))
  const added = change.addRows && (change.after ?? Math.max(0, ...sheet.rows.keys()))
  if (change.addRows) addRows(book, sheet, list('addRows'), added)
  if (change.addColumns) addColumns(book, sheet, list('addColumns'), change.afterColumn)
  if (change.sort) sortRows(book, sheet, change.sort)
  refuseRotaCells(book, sheet, change)
  const before = new Map()
  for (const [name, value] of Object.entries(change.set ?? {})) {
    const at = cellAt(name)
    before.set(name, shownValue(book, sheet.rows.get(at.row)?.cells.get(at.column)))
    const given = added && change.addRows[at.row - added - 1]?.[at.column - 1]
    if (given !== undefined && given !== null && given !== '')
      throw new Error(
        `set would overwrite ${JSON.stringify(given)} in ${name}, a row that this change adds. Rows below it have moved down by ${change.addRows.length}, and totals that ended at row ${added} already include it`,
      )
    setCell(book, sheet, at, value)
  }
  tellReplaced(book, sheet, before)
  if (change.rota) fillRota(book, sheet, change.rota)
  const styled = (range, style) => {
    for (const at of cellsIn(range, Math.max(1, ...sheet.rows.keys()))) {
      if (!sheet.rows.get(at.row)?.cells.has(at.column)) setCell(book, sheet, at, null)
      const cell = sheet.rows.get(at.row).cells.get(at.column)
      cell.style = style(cell.style)
    }
  }
  for (const [range, source] of Object.entries(change.copyFormat ?? {})) {
    const { row, column } = cellAt(source)
    styled(range, () => sheet.rows.get(row)?.cells.get(column)?.style ?? 0)
  }
  for (const [range, format] of Object.entries(change.format ?? {}))
    styled(range, (style) => book.styles.with(style, format))
  if (change.formatRows)
    for (const { where, format } of list('formatRows'))
      for (const row of rowsWhere(book, sheet, where))
        for (const cell of sheet.rows.get(row).cells.values())
          cell.style = book.styles.with(cell.style, format ?? {})
  if (change.merge) {
    const known = /<mergeCells\b[^>]*>([\s\S]*?)<\/mergeCells>/.exec(sheet.tail)?.[1] ?? ''
    const added = list('merge').map((range) => `<mergeCell ref="${escapeXml(range)}"/>`)
    const later =
      /<(?:phoneticPr|conditionalFormatting|dataValidations|hyperlinks|printOptions|pageMargins|pageSetup|headerFooter|rowBreaks|colBreaks|customProperties|cellWatches|ignoredErrors|smartTags|drawing|legacyDrawing|legacyDrawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b|<\/worksheet>/
    sheet.tail = setAttributes(
      sheet.tail,
      'mergeCells',
      later,
      `<mergeCells>${known}${added.join('')}</mergeCells>`,
    )
  }
  const lastRow = Math.max(1, ...sheet.rows.keys())
  for (const [given, choices] of Object.entries(change.dropdowns ?? {})) {
    const cells = cellsIn(given, lastRow)
    const range = [cells[0], cells.at(-1)]
      .map(({ row, column }) => `${columnLetters(column)}${row}`)
      .join(':')
    addDropdown(sheet, range, choices)
    const others = Array.isArray(choices)
      ? cells
          .map(({ row, column }) => sheet.rows.get(row)?.cells.get(column)?.value ?? '')
          .filter((value) => value !== '' && !choices.map(String).includes(String(value)))
      : []
    notes.push({
      dropdown: range,
      ...(others.length > 0 && { valuesNotInTheList: [...new Set(others)].slice(0, 5) }),
    })
  }
  if (change.rules)
    for (const { format, ...rule } of list('rules'))
      notes.push({ rule: addRule(sheet, rule, book.styles.rule(format)), where: rule.where })
  if (change.deleteComments) deleteComments(book.office, sheet, change.deleteComments)
  if (change.comments) addComments(book.office, sheet, change.comments)
  if (change.widths) setWidths(sheet, change.widths)
  if (change.freezeRows !== undefined) freezeRows(sheet, change.freezeRows)
  if (change.rows || change.addRows) refuseWrongWeekdays(book, sheet)
  if (change.rows) {
    fitPrint(sheet)
    refuseWrongRota(book, sheet, change.worksOnHolidays)
    tellMissingDates(book, sheet)
  }
  if (change.renameTo) renameSheet(book, sheet, change.renameTo)
}

/** Changes the cells of a workbook in place, or makes one from null, and keeps everything else. */
export async function writeExcel(original, changes) {
  const book = openBook(original ? new Uint8Array(original) : emptyWorkbook())
  for (const change of changes) apply(book, change)
  if (book.sheets.length === 0) throw new Error('A new workbook needs a sheet with rows')
  return save(book)
}

/** What a reader sees of a sheet beyond its values. */
export function looksOf(office, path) {
  const xml = office.text(path) ?? ''
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(office.text(STYLES) ?? '')?.[1] ?? ''
  const plain = (tag) =>
    ['fontId', 'fillId', 'borderId'].every((name) => Number(attribute(tag, name) ?? 0) === 0)
  const styled = new Set(
    [...xfs.matchAll(/<xf\b[^>]*>/g)].flatMap(([tag], i) => (plain(tag) ? [] : [String(i)])),
  )
  return [
    [...xml.matchAll(/<c\b[^>]*>/g)].some(([tag]) => styled.has(attribute(tag, 's'))) &&
      'colors, fonts and borders',
    /<pane\b/.test(xml) && 'frozen rows',
    /<conditionalFormatting\b/.test(xml) && 'conditional formatting',
    /<dataValidation\b/.test(xml) && 'input lists',
  ].filter(Boolean)
}
