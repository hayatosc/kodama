import { inflateRawSync } from 'node:zlib'
import { commentLines, sheetComments, slideComments } from './comments.js'
import { builtInFormat, formatNumber } from './number-format.js'
import { outlineOf } from './outline.js'
import { attribute, elements, relations, tokens } from './xml.js'

// The most characters a cell can hold in Excel.
const MAX_CELL_CHARACTERS = 32_767
const MAX_COLUMNS = 256
const MAX_CHART_POINTS = 2_000
const CHART_FIELDS = { tx: 'name', cat: 'labels', xVal: 'labels', val: 'values', yVal: 'values' }
const DATE_FORMATS = [
  [14, 22],
  [27, 36],
  [45, 47],
  [50, 58],
]

export default {
  async fetch(request) {
    const { searchParams } = new URL(request.url)
    const limits = { bytes: Number(searchParams.get('bytes')) }
    const budget = { inflated: Number(searchParams.get('inflated')) }
    const formatted = searchParams.get('formatted') === '1'
    const data = Buffer.from(await request.arrayBuffer())
    let parts
    let kind
    try {
      const files = archive(data, budget)
      if (files.has('word/document.xml'))
        [kind, parts] = ['document', documentText(files, formatted)]
      else if (files.has('xl/workbook.xml'))
        [kind, parts] = ['workbook', workbookText(files, formatted)]
      else if (files.has('ppt/presentation.xml')) [kind, parts] = ['slides', slidesText(files)]
      else return Response.json({ text: '', complete: true })
      return Response.json({ ...collect(parts, limits.bytes), kind })
    } catch (error) {
      return new Response(null, { status: error?.code === 'ERR_BUFFER_TOO_LARGE' ? 413 : 422 })
    }
  },
}

function collect(parts, limit) {
  const text = []
  let size = 0
  for (const part of parts) {
    const bytes = Buffer.from(part)
    if (size + bytes.length > limit) {
      let end = limit - size
      while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--
      text.push(bytes.toString('utf8', 0, end))
      return { text: text.join(''), complete: false }
    }
    text.push(part)
    size += bytes.length
  }
  return { text: text.join(''), complete: true }
}

function archive(data, budget) {
  let end = data.length - 22
  while (end >= 0 && data.readUInt32LE(end) !== 0x06054b50) end--
  if (end < 0) throw new Error('not_a_zip')
  const entries = new Map()
  let at = data.readUInt32LE(end + 16)
  for (let left = data.readUInt16LE(end + 10); left > 0; left--) {
    if (data.readUInt32LE(at) !== 0x02014b50) throw new Error('damaged_zip')
    const nameEnd = at + 46 + data.readUInt16LE(at + 28)
    entries.set(data.toString('utf8', at + 46, nameEnd), {
      method: data.readUInt16LE(at + 10),
      size: data.readUInt32LE(at + 20),
      start: data.readUInt32LE(at + 42),
    })
    at = nameEnd + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32)
  }
  return {
    has: (name) => entries.has(name),
    read(name) {
      const entry = entries.get(name)
      if (!entry) return ''
      const { method, size, start } = entry
      const from = start + 30 + data.readUInt16LE(start + 26) + data.readUInt16LE(start + 28)
      const packed = data.subarray(from, from + size)
      const bytes =
        method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: budget.inflated })
      budget.inflated = Math.max(1, budget.inflated - bytes.length)
      return bytes.toString('utf8')
    },
  }
}

const PARAGRAPH_LOOK = new Set(['pStyle', 'numId', 'ilvl', 'outlineLvl'])

/** Paragraphs as lines and table rows as tab-separated lines. */
function* paragraphs(xml, markOf) {
  let line = ''
  let reading = false
  let skipped = 0
  let cells = 0
  let start = 0
  let look = {}
  let past = false
  let spanned = 1
  const cellStarts = []
  for (const token of tokens(xml)) {
    if (token.name === 'Fallback') skipped += token.open ? (token.close ? 0 : 1) : -1
    if (skipped > 0) continue
    if (token.text !== undefined) {
      if (reading) line += token.text
      continue
    }
    if (token.name === 't') reading = token.open && !token.close
    else if (token.name === 'tab' && token.open && !token.attributes.includes('val=')) line += '\t'
    else if ((token.name === 'br' || token.name === 'cr') && token.open) line += cells ? ' ' : '\n'
    else if (token.name === 'pPrChange') past = token.open && !token.close
    else if (PARAGRAPH_LOOK.has(token.name)) {
      if (token.open && !past) look[token.name] ??= attribute(token.attributes, 'w:val')
    } else if (token.name === 'tc') {
      cells += token.open ? 1 : -1
      if (token.open) {
        cellStarts.push(line.length)
        spanned = 1
      } else {
        const from = cellStarts.pop()
        line = line.slice(0, from) + line.slice(from).trimEnd() + '\t'.repeat(spanned)
        spanned = 1
      }
    } else if (token.name === 'gridSpan' && token.open)
      spanned = Number(attribute(token.attributes, 'w:val') ?? 1)
    else if (token.name === 'tr' && token.close) {
      yield `${line.replace(/\t$/, '')}\n`
      line = ''
    } else if (token.name === 'p') {
      if (token.open) {
        start = line.length
        look = {}
      }
      if (!token.close) continue
      if (markOf) {
        const mark = markOf(look, cells > 0)
        if (line.length > start) line = line.slice(0, start) + mark + line.slice(start)
      }
      if (cells) line += ' '
      else {
        yield `${line}\n`
        line = ''
      }
    }
  }
}

/** `formatted` marks headings and lists; otherwise only the numbers that Word adds are told. */
function* documentText(files, formatted) {
  const outlineOfNext = outlineOf(files).counter()
  let numbered = false
  let told = false
  const lines = paragraphs(files.read('word/document.xml'), (look, inCell) => {
    const { heading, depth, label, bullet } = outlineOfNext(look)
    if (!formatted) {
      if (!label || bullet) return ''
      numbered = true
      return `⟨${label}⟩ `
    }
    if (inCell || (!heading && !label)) return label ? `${label} ` : ''
    return `\uFFFE${heading ?? ''}|${depth}|${label}\uFFFE`
  })
  for (const line of lines) {
    if (numbered && !told) {
      told = true
      yield '[Numbers in ⟨ ⟩ are added by Word. They are not part of the text and continue by themselves, so leave them out when you search, replace or add text.]\n'
    }
    yield line
  }
  const notes = [...paragraphs(files.read('word/footnotes.xml'))].filter((note) => note.trim())
  if (notes.length > 0) yield `\n[Footnotes]\n${notes.join('')}`
  yield* reviewText(files)
  yield* drawnData(files, 'word/document.xml')
  if (!formatted) yield* marginText(files)
}

function* marginText(files) {
  const told = new Set()
  for (const { type, target } of relations(files, 'word/document.xml').values()) {
    const kind = /\/(header|footer)$/.exec(type)?.[1]
    if (!kind) continue
    const xml = files.read(target)
    const text = [...paragraphs(xml)].filter((line) => line.trim()).join('')
    const numbered = /\bPAGE\b/.test(xml) ? ', with page numbers' : ''
    const shown = `\n[${kind === 'header' ? 'Header' : 'Footer'}${numbered}]\n${text}`
    if ((text || numbered) && !told.has(shown)) yield shown
    told.add(shown)
  }
}

const CHANGED = { ins: 'inserted', moveTo: 'inserted', del: 'deleted', moveFrom: 'deleted' }

/** Who commented on which text, and who inserted or deleted what. */
function* reviewText(files) {
  const quotes = new Map()
  const open = new Set()
  const changes = []
  let change
  let reading = false
  for (const token of tokens(files.read('word/document.xml'))) {
    const { name, text } = token
    if (text !== undefined) {
      if (!reading) continue
      if (change) change.text += text
      if (reading === 't') for (const id of open) quotes.set(id, quotes.get(id) + text)
    } else if (name === 't' || name === 'delText') reading = token.open && !token.close && name
    else if (name === 'commentRangeStart') {
      open.add(attribute(token.attributes, 'w:id'))
      quotes.set(attribute(token.attributes, 'w:id'), '')
    } else if (name === 'commentRangeEnd') open.delete(attribute(token.attributes, 'w:id'))
    else if (Object.hasOwn(CHANGED, name)) {
      if (token.open && !token.close) {
        change = { name, author: attribute(token.attributes, 'w:author') ?? 'Someone', text: '' }
        changes.push(change)
      } else if (token.close && !token.open) change = undefined
    }
  }
  const done = new Set(
    elements(files.read('word/commentsExtended.xml'), 'commentEx')
      .filter((one) => ['1', 'true'].includes(attribute(one, 'w15:done')))
      .map((one) => attribute(one, 'w15:paraId')),
  )
  const comments = files
    .read('word/comments.xml')
    .split(/(?=<w:comment\s)/)
    .slice(1)
  if (comments.length > 0) yield '\n[Comments]\n'
  for (const xml of comments) {
    const [start] = elements(xml, 'comment')
    const quote = quotes.get(attribute(start, 'w:id'))
    const resolved = elements(xml, 'p').some((one) => done.has(attribute(one, 'w14:paraId')))
    const lines = Array.from(paragraphs(xml), (line) => line.trim())
      .filter(Boolean)
      .join(' ')
    yield `${attribute(start, 'w:author') ?? ''}${quote ? ` on "${quote}"` : ''}${resolved ? ' (resolved)' : ''}: ${lines}\n`
  }
  const made = changes.filter((one) => one.text.trim())
  if (made.length > 0) yield '\n[Tracked changes]\n'
  for (const one of made) yield `${one.author} ${CHANGED[one.name]} "${one.text}"\n`
}

/** Charts and diagrams are kept in parts of their own; the text they are placed in only names them. */
function* drawnData(files, part) {
  for (const { type, target } of relations(files, part).values()) {
    if (type.endsWith('/chart')) yield* chartText(files.read(target))
    else if (type.endsWith('/diagramData'))
      for (const line of paragraphs(files.read(target))) if (line.trim()) yield line
  }
}

function* chartText(xml) {
  const { title, series } = chartData(xml)
  if (series.length === 0) return
  yield `[Chart] ${title}\n`
  const labelsOf = ({ labels }) => labels.join('\t')
  const groups = []
  for (const one of series) {
    const group = groups.at(-1)
    if (group && labelsOf(group[0]) === labelsOf(one)) group.push(one)
    else groups.push([one])
  }
  for (const group of groups) {
    const rows = Math.max(
      ...group.map(({ labels, values }) => Math.max(labels.length, values.length)),
    )
    yield `\t${group.map(({ name }) => name.join(' ')).join('\t')}\n`
    for (let row = 0; row < rows; row++)
      yield `${[group[0].labels[row] ?? row + 1, ...group.map(({ values }) => values[row] ?? '')].join('\t')}\n`
  }
}

function chartData(xml) {
  const series = []
  const title = []
  let one
  let field
  let point = 0
  let part
  let plotted = false
  let isDate = false
  let format = ''
  for (const token of tokens(xml)) {
    const { name, text } = token
    if (text !== undefined) {
      if (part === 't' && !plotted) title.push(text)
      else if (part === 'formatCode') format += text
      else if (part === 'v' && field && point < MAX_CHART_POINTS) {
        const value = ((isDate && dateText(Number(text), false)) || text).replaceAll(/\s+/g, ' ')
        // The levels of a grouped label share an index, the innermost first.
        one[field][point] =
          one[field][point] === undefined ? value : `${value} ${one[field][point]}`
      }
    } else if (name === 'plotArea') plotted = true
    else if (name === 'ser') {
      if (token.open) series.push((one = { name: [], labels: [], values: [] }))
      if (token.close) one = undefined
    } else if (one && name in CHART_FIELDS) {
      field = token.close ? undefined : CHART_FIELDS[name]
      isDate = false
      format = ''
      point = 0
    } else if (name === 'pt' && token.open) point = Number(attribute(token.attributes, 'idx'))
    else if (name === 't' || name === 'v' || name === 'formatCode') {
      part = token.close ? undefined : name
      if (name === 'formatCode' && token.close) isDate = isDateFormat(format)
    }
  }
  return { title: title.join('').replaceAll(/\s+/g, ' ').trim(), series }
}

function* slidesText(files) {
  const slides = relations(files, 'ppt/presentation.xml')
  let number = 0
  for (const attributes of elements(files.read('ppt/presentation.xml'), 'sldId')) {
    const slide = slides.get(attribute(attributes, '[\\w.-]+:id'))
    if (!slide) continue
    const xml = files.read(slide.target)
    const hidden = /<(?:[\w.-]+:)?sld\s[^>]*\bshow="0"/.test(xml) ? ', hidden' : ''
    yield `[Slide ${++number}${hidden}]\n`
    for (const line of paragraphs(xml)) if (line.trim()) yield line
    yield* drawnData(files, slide.target)
    for (const { type, target } of relations(files, slide.target).values()) {
      if (!type.endsWith('/notesSlide')) continue
      const notes = [...paragraphs(files.read(target))].filter((line) => line.trim())
      if (notes.length > 0) yield `[Notes]\n${notes.join('')}`
    }
    yield* commentLines(slideComments(files, slide.target))
    yield '\n'
  }
}

function sharedStrings(xml) {
  const strings = []
  let text = ''
  let reading = false
  let phonetic = false
  for (const token of tokens(xml)) {
    if (token.text !== undefined) text += reading && !phonetic ? token.text : ''
    else if (token.name === 'rPh') phonetic = !token.close
    else if (token.name === 't') reading = !token.close
    else if (token.name === 'si' && token.close) {
      strings.push(text)
      text = ''
    }
  }
  return strings
}

function isDateFormat(code) {
  return /[ymdhs]/i.test(
    code.replaceAll(
      /"[^"]*"|\\.|\[(?:\$[^\]]*|black|blue|cyan|green|magenta|red|white|yellow)\]|general/gi,
      '',
    ),
  )
}

const isElapsedFormat = (code) => /\[[hms]+\]/i.test(code)

function cellStyles(xml) {
  const custom = new Map(
    elements(xml, 'numFmt').map((attributes) => [
      Number(attribute(attributes, 'numFmtId')),
      attribute(attributes, 'formatCode') ?? '',
    ]),
  )
  const styleOf = (id) => {
    const code = custom.get(id)
    if (code === undefined)
      return {
        code: builtInFormat(id),
        elapsed: id === 46,
        date: DATE_FORMATS.some(([from, to]) => id >= from && id <= to),
      }
    return { code, elapsed: isElapsedFormat(code), date: isDateFormat(code) }
  }
  const formats = /<(?:[\w.-]+:)?cellXfs[\s\S]*?<\/(?:[\w.-]+:)?cellXfs>/.exec(xml)?.[0] ?? ''
  return elements(formats, 'xf').map((attributes) =>
    styleOf(Number(attribute(attributes, 'numFmtId'))),
  )
}

function dateText(serial, since1904) {
  if (!Number.isFinite(serial) || serial < 0) return undefined
  const days = since1904 ? serial + 1462 : serial < 60 ? serial + 1 : serial
  const time = Math.round(days * 86_400) * 1000
  const date = new Date(Date.UTC(1899, 11, 30) + time)
  if (Number.isNaN(date.getTime())) return undefined
  const [day, clock] = date.toISOString().split('T')
  const hours = clock.slice(0, clock.startsWith(':00', 5) ? 5 : 8)
  if (serial < 1 && !since1904) return hours
  return time % 86_400_000 === 0 ? day : `${day} ${hours}`
}

/** Hours can pass 24 here, as in the total of a time sheet. */
function elapsedText(days) {
  if (!Number.isFinite(days)) return undefined
  const seconds = Math.round(Math.abs(days) * 86_400)
  const pair = (value) => String(value).padStart(2, '0')
  const clock = `${Math.floor(seconds / 3600)}:${pair(Math.floor(seconds / 60) % 60)}`
  return `${days < 0 ? '-' : ''}${clock}${seconds % 60 ? `:${pair(seconds % 60)}` : ''}`
}

function columnOf(reference) {
  let column = 0
  for (const letter of /^[A-Z]*/.exec(reference)[0])
    column = column * 26 + letter.charCodeAt(0) - 64
  return column - 1
}

function* workbookText(files, formatted) {
  const workbook = files.read('xl/workbook.xml')
  const targets = relations(files, 'xl/workbook.xml')
  const strings = sharedStrings(files.read('xl/sharedStrings.xml'))
  const styles = cellStyles(files.read('xl/styles.xml'))
  const [properties = ''] = elements(workbook, 'workbookPr')
  const since1904 = ['1', 'true'].includes(attribute(properties, 'date1904'))
  const numberText = (text, style) => valueText(text, styles[style], since1904, formatted)
  for (const attributes of elements(workbook, 'sheet')) {
    const sheet = targets.get(attribute(attributes, '[\\w.-]+:id'))
    if (!sheet?.type.endsWith('/worksheet')) continue
    const hidden = (attribute(attributes, 'state') ?? 'visible') === 'visible' ? '' : ', hidden'
    const xml = files.read(sheet.target)
    const comments = sheetComments(files, sheet.target)
    yield `[Sheet ${JSON.stringify(attribute(attributes, 'name') ?? '')}${hidden}${sheetCharts(files, sheet.target)}${comments.length > 0 ? `, ${comments.length} comments below the rows` : ''}; each line is a row number and its cells from column A${lastColumn(xml)}]\n`
    yield* sheetRows(xml, strings, numberText)
    yield* commentLines(comments)
    yield '\n'
  }
}

/** Only the titles: the numbers are in the cells already, and rows of text are added up by code. */
function sheetCharts(files, part) {
  const titles = [...relations(files, part).values()]
    .filter(({ type }) => type.endsWith('/drawing'))
    .flatMap(({ target }) => [...relations(files, target).values()])
    .filter(({ type }) => type.endsWith('/chart'))
    .map(({ target }) => JSON.stringify(chartData(files.read(target)).title))
  return titles.length > 0 ? `, charts: ${titles.join(', ')}` : ''
}

/** Readers count the row number as a column when they are not told where the cells end. */
function lastColumn(xml) {
  let last = ''
  for (const [, letters] of xml.matchAll(/<c\s(?:[^>]*?\s)?r="([A-Z]+)\d+"[^>]*(?<!\/)>/g))
    if (letters.length > last.length || (letters.length === last.length && letters > last))
      last = letters
  return last && ` to ${last}`
}

function* sheetRows(xml, strings, numberText) {
  let number = 0
  let cells = []
  let cell
  let part
  let phonetic = false
  for (const token of tokens(xml)) {
    if (token.text !== undefined) {
      if (cell && part && !phonetic) cell[part] += token.text
    } else if (token.name === 'row') {
      if (token.open) {
        number = Number(attribute(token.attributes, 'r') ?? number + 1)
        cells = []
      }
      if (token.close && cells.some(Boolean))
        yield `${number}\t${Array.from(cells, (value) => value ?? '').join('\t')}\n`
    } else if (token.name === 'c') {
      if (token.open) {
        const reference = attribute(token.attributes, 'r')
        cell = {
          column: reference ? columnOf(reference) : cells.length,
          type: attribute(token.attributes, 't'),
          style: Number(attribute(token.attributes, 's') ?? 0),
          v: '',
          f: '',
          t: '',
        }
      }
      if (token.close) {
        const text = cellText(cell, strings, numberText)
          .slice(0, MAX_CELL_CHARACTERS)
          .replaceAll(/\s+/g, ' ')
        if (text && cell.column < MAX_COLUMNS) cells[cell.column] = text
        cell = undefined
      }
    } else if (token.name === 'rPh') phonetic = !token.close
    else if (['v', 'f', 't'].includes(token.name)) part = token.close ? undefined : token.name
  }
}

function cellText({ type, style, v, f, t }, strings, numberText) {
  if (type === 's') return strings[Number(v)] ?? ''
  if (type === 'inlineStr') return t
  if (type === 'b') return v === '1' ? 'TRUE' : 'FALSE'
  if (v === '') return f ? `=${f}` : ''
  return type === undefined || type === 'n' ? numberText(v, style) : v
}

function valueText(text, style, since1904, formatted) {
  const value = Number(text)
  const time = style?.elapsed ? elapsedText(value) : style?.date && dateText(value, since1904)
  if (time) return time
  return formatted && Number.isFinite(value) ? formatNumber(value, style?.code) : text
}
