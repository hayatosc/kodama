import { attribute, CONTENT, OFFICE, openPackage, writeZip } from 'office-package'
import {
  DOCUMENT,
  PRESENTATION,
  WORD,
  SLIDES,
  parse,
  write,
  element,
  child,
  copy,
  find,
  pieces,
  textOf,
  paragraphsOf,
  allText,
  cellText,
  setText,
} from 'office-tree'
import { outlineOf } from 'office-outline'
import { notesOf, putTable } from 'slide-parts'
import { addMarginText, addPageNumbers, tableOfContents } from 'word-layout'
import { acceptChanges, addComment, deleteComments, tracker, withoutHistory } from 'word-review'

/** How much of the start, and of the rest of the end, two texts share. */
function shared(from, to) {
  const most = Math.min(from.length, to.length)
  let start = 0
  while (start < most && from[start] === to[start]) start++
  let end = 0
  while (end < most - start && from.at(-1 - end) === to.at(-1 - end)) end++
  return [start, end]
}

const words = new Intl.Segmenter('ja', { granularity: 'word' })

/** Like shared, but by whole words and numbers, for changes that a person reads. */
function sharedWords(from, to) {
  const [old, made] = [from, to].map((text) =>
    Array.from(words.segment(text), ({ segment }) => segment),
  )
  const [start, end] = shared(old, made)
  const length = (list) => list.join('').length
  return [length(old.slice(0, start)), length(old.slice(old.length - end))]
}

/**
 * Text can be split over pieces with different formats. Only the part that differs is replaced, and
 * takes the format of the first piece it touches.
 */
function replaceIn(paragraph, from, to, kind, track) {
  const [before, after] = track ? sharedWords(from, to) : shared(from, to)
  const old = from.length - before - after
  const all = pieces(paragraph, kind)
  let count = 0
  let at = all
    .map(({ text }) => text)
    .join('')
    .lastIndexOf(from)
  while (at >= 0) {
    let start = 0
    const first = at + before
    let left = to.slice(before, to.length - after)
    if (track) track.replace(paragraph, first, old, left)
    else
      for (const piece of all) {
        const end = start + piece.text.length
        const [a, b] = [Math.max(first, start), Math.min(first + old, end)]
        const inserted = old === 0 && left && first >= start && first <= end
        if ((a < b || inserted) && piece.node) {
          piece.text =
            piece.text.slice(0, a - start) + left + piece.text.slice(Math.max(a, b) - start)
          left = ''
          setText(piece.node, piece.text, kind)
        }
        start = end
      }
    count++
    if (at === 0) break
    at = all
      .map(({ text }) => text)
      .join('')
      .lastIndexOf(from, at - 1)
  }
  return count
}

function firstRun(paragraph, kind) {
  const runs = [...find(paragraph, `${kind.prefix}:r`, [`${kind.prefix}:p`])].map(
    ({ node }) => node,
  )
  return runs.find((run) => textOf(run, kind).trim()) ?? runs[0]
}

function paragraphLike(model, text, kind) {
  const { prefix } = kind
  const properties = withoutHistory(copy(child(model, `${prefix}:pPr`) ?? element(`${prefix}:pPr`)))
  properties.children = properties.children.filter(({ name }) => name !== 'w:sectPr')
  const look = child(firstRun(model, kind), `${prefix}:rPr`)
  const content = element(`${prefix}:t`)
  setText(content, text, kind)
  return element(`${prefix}:p`, '', [
    properties,
    ...(text
      ? [element(`${prefix}:r`, '', [...(look ? [withoutHistory(copy(look))] : []), content])]
      : []),
  ])
}

const short = (text) => JSON.stringify(text.length > 40 ? `${text.slice(0, 40)}…` : text)

function textNamed(value, name) {
  if (typeof value !== 'string' || value === '')
    throw new Error(`${name} must be a text of the file`)
  return value
}

/** The paragraph with exactly this text, or else one that has it; those outside tables come first. */
function paragraphNamed(roots, text, kind) {
  textNamed(text, 'after, before, like, delete and format')
  const inTable = ({ parents }) => parents.some(({ name }) => name === `${kind.prefix}:tc`)
  const all = roots
    .flatMap((root) => paragraphsOf(root, kind))
    .toSorted((a, b) => Number(inTable(a)) - Number(inTable(b)))
  const found =
    all.find(({ node }) => textOf(node, kind).trim() === text.trim()) ??
    all.find(({ node }) => textOf(node, kind).includes(text))
  if (!found) throw new Error(`No paragraph has the text ${short(text)}`)
  return found
}

function rowNamed(roots, text, kind) {
  textNamed(text, 'afterRow and deleteRow')
  const rows = roots.flatMap((root) => [...find(root, `${kind.prefix}:tr`)])
  const exact = ({ node }) =>
    paragraphsOf(node, kind).some((one) => textOf(one.node, kind).trim() === text.trim())
  const found = rows.find(exact) ?? rows.find(({ node }) => allText(node, kind).includes(text))
  if (!found) throw new Error(`No table row has the text ${short(text)}`)
  return found
}

const place = ({ node, parents }) => {
  const list = parents.at(-1).children
  return { list, index: list.indexOf(node) }
}

function rowLike(model, values, kind) {
  const { prefix } = kind
  const row = copy(model)
  row.attributes = row.attributes.replace(/\s\w+:(?:paraId|textId)="[^"]*"/g, '')
  row.children = row.children.filter(({ name }) => name !== 'a:extLst')
  const settings = child(row, 'w:trPr')
  if (settings) withoutHistory(settings)
  const cells = row.children.filter(({ name }) => name === `${prefix}:tc`)
  if (!Array.isArray(values) || values.length !== cells.length)
    throw new Error(`Each new row needs ${cells.length} texts, as the row it follows has`)
  for (const [i, cell] of cells.entries()) {
    const body = prefix === 'a' ? child(cell, 'a:txBody') : cell
    const [first] = paragraphsOf(body, kind)
    body.children = [
      ...body.children.filter(({ name }) => /^(?:w:tcPr|a:bodyPr|a:lstStyle)$/.test(name)),
      paragraphLike(first?.node ?? element(`${prefix}:p`), cellText(values[i]), kind),
    ]
  }
  return row
}

const WORD_LOOKS = [
  'rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof',
  'snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd',
  'fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath',
]
  .join(' ')
  .split(' ')
  .map((name) => `w:${name}`)

function colorCode(value) {
  const found = /^#?([\dA-Fa-f]{6})$/.exec(value)
  if (!found) throw new Error(`Write a color as 1F4E79, not ${value}`)
  return found[1].toUpperCase()
}

function formatRun(run, { bold, italic, color, size }, kind) {
  const name = `${kind.prefix}:rPr`
  let look = child(run, name)
  if (!look) run.children.unshift((look = element(name)))
  if (kind === SLIDES) {
    const put = (key, value) => {
      if (value === undefined) return
      look.attributes = `${look.attributes.replace(new RegExp(`\\s${key}="[^"]*"`), '')} ${key}="${value}"`
    }
    put('b', bold === undefined ? undefined : bold ? 1 : 0)
    put('i', italic === undefined ? undefined : italic ? 1 : 0)
    put('sz', size === undefined ? undefined : Math.round(size * 100))
    if (color !== undefined) {
      look.children = look.children.filter((one) => !/^a:\w*Fill$/.test(one.name))
      const fill = element('a:solidFill', '', [element('a:srgbClr', ` val="${colorCode(color)}"`)])
      look.children.splice(look.children[0]?.name === 'a:ln' ? 1 : 0, 0, fill)
    }
    return
  }
  const put = (key, attributes) => {
    look.children = look.children.filter((one) => one.name !== key)
    if (attributes === undefined) return
    const rank = WORD_LOOKS.indexOf(key)
    const next = look.children.findIndex((one) => WORD_LOOKS.indexOf(one.name) > rank)
    look.children.splice(next < 0 ? look.children.length : next, 0, element(key, attributes))
  }
  if (bold !== undefined) put('w:b', bold ? '' : ' w:val="0"')
  if (italic !== undefined) put('w:i', italic ? '' : ' w:val="0"')
  if (color !== undefined) put('w:color', ` w:val="${colorCode(color)}"`)
  if (size !== undefined)
    for (const key of ['w:sz', 'w:szCs']) put(key, ` w:val="${Math.round(size * 2)}"`)
}

const CHANGES = {
  replace: ['with', 'in'],
  add: ['after', 'before'],
  addRows: ['afterRow'],
  delete: [],
  deleteRow: [],
  deleteTable: [],
  format: ['bold', 'italic', 'color', 'size'],
}
const WORD_CHANGES = {
  comment: ['on'],
  deleteComment: [],
  acceptChanges: [],
  header: [],
  footer: [],
  pageNumbers: [],
}
const SLIDE_CHANGES = {
  table: [],
  notes: [],
  addSlide: ['like', 'after'],
  deleteSlide: [],
  moveSlide: ['to'],
}

function kindOf(change, allowed) {
  const names = Object.keys(allowed).filter((name) => name in change)
  if (names.length !== 1)
    throw new Error(`Each change needs one of ${Object.keys(allowed).join(', ')}`)
  const unknown = Object.keys(change).find(
    (key) => key !== names[0] && key !== 'slide' && !allowed[names[0]].includes(key),
  )
  if (unknown)
    throw new Error(
      `${names[0]} takes ${allowed[names[0]].join(', ') || 'nothing else'}, not ${unknown}`,
    )
  return names[0]
}

/** The heading with this text and all below it, up to the next heading of its kind. */
function chapterOf(root, text, roleOf) {
  const all = child(child(root, 'w:document'), 'w:body')?.children ?? []
  const styleOf = (node) => numberLookOf(node).pStyle
  const isHeading = (node) => node.name === 'w:p' && roleOf(node) === 'heading'
  const start = all.findIndex((node) => isHeading(node) && textOf(node, WORD).includes(text))
  if (start < 0) return []
  const length = all
    .slice(start + 1)
    .findIndex((node) => isHeading(node) && styleOf(node) === styleOf(all[start]))
  return [element('', '', all.slice(start, length < 0 ? undefined : start + 1 + length))]
}

function replaceText(roots, { replace, with: to, in: within }, kind, { track, roleOf } = {}) {
  textNamed(replace, 'replace')
  if (typeof to !== 'string') throw new Error('with must be the new text')
  if (/[\n\t]/.test(to)) throw new Error('with must be one line. Use add for new paragraphs')
  let scopes = roots
  if (within !== undefined) {
    const rows = roots.flatMap((root) => [...find(root, `${kind.prefix}:tr`)])
    const inRow = rows.filter(({ node }) => allText(node, kind).includes(within))
    const units = inRow.length > 0 ? inRow : roots.flatMap((root) => paragraphsOf(root, kind))
    scopes = units.flatMap(({ node }) =>
      allText(element('', '', [node]), kind).includes(within) ? [element('', '', [node])] : [],
    )
  }
  const replaceAll = (parts) =>
    parts
      .flatMap((part) => paragraphsOf(part, kind))
      .reduce((sum, { node }) => sum + replaceIn(node, replace, to, kind, track), 0)
  const count =
    replaceAll(scopes) ||
    (within !== undefined && roleOf ? replaceAll(chapterOf(roots[0], within, roleOf)) : 0)
  if (count === 0)
    throw new Error(`Nothing has the text ${short(replace)}${within ? ` in ${short(within)}` : ''}`)
}

function textWidth(root) {
  const section = [...find(root, 'w:sectPr')].at(-1)?.node
  const size = (name, key) => Number(attribute(child(section, name)?.attributes ?? '', key) ?? NaN)
  const width = size('w:pgSz', 'w:w') - size('w:pgMar', 'w:left') - size('w:pgMar', 'w:right')
  return width > 0 ? width : 9000
}

function tableLike(roots, rows, like) {
  const tables = roots.flatMap((root) => [...find(root, 'w:tbl')])
  const model = (
    like === undefined ? tables[0] : tables.find(({ node }) => allText(node, WORD).includes(like))
  )?.node
  const columns = Math.max(...rows.map((row) => row.length))
  const texts = rows.map((row) => Array.from({ length: columns }, (_, i) => cellText(row[i])))
  const lines = model?.children.filter(({ name }) => name === 'w:tr') ?? []
  const grid = (child(model, 'w:tblGrid')?.children ?? []).reduce(
    (sum, one) => sum + Number(attribute(one.attributes ?? '', 'w:w') ?? 0),
    0,
  )
  const total = grid || textWidth(roots[0])
  const width = Math.floor(total / columns)
  const cell = (source, text) => {
    const look = source && child(source, 'w:tcPr')
    const properties = look ? withoutHistory(copy(look)) : element('w:tcPr')
    properties.children = [
      element('w:tcW', ` w:w="${width}" w:type="dxa"`),
      ...properties.children.filter(
        ({ name }) => !['w:tcW', 'w:gridSpan', 'w:vMerge', 'w:hMerge'].includes(name),
      ),
    ]
    const paragraph = source && paragraphsOf(source, WORD)[0]?.node
    return element('w:tc', '', [properties, paragraphLike(paragraph ?? element('w:p'), text, WORD)])
  }
  const side = (name) => element(name, ' w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"')
  const borders = ['w:top', 'w:left', 'w:bottom', 'w:right', 'w:insideH', 'w:insideV'].map(side)
  return element('w:tbl', '', [
    model
      ? copy(child(model, 'w:tblPr'))
      : element('w:tblPr', '', [
          element('w:tblW', ` w:w="${total}" w:type="dxa"`),
          element('w:tblBorders', '', borders),
        ]),
    element(
      'w:tblGrid',
      '',
      texts[0].map(() => element('w:gridCol', ` w:w="${width}"`)),
    ),
    ...texts.map((row, r) => {
      const source = lines[Math.min(r, lines.length - 1)]
      const cells = source?.children.filter(({ name }) => name === 'w:tc') ?? []
      const look = source && child(source, 'w:trPr')
      return element('w:tr', '', [
        ...(look ? [withoutHistory(copy(look))] : []),
        ...row.map((text, c) => cell(cells[Math.min(c, cells.length - 1)], text)),
      ])
    }),
  ])
}

const value = (node, name) => attribute(child(node, name)?.attributes ?? '', 'w:val')

/** What each paragraph of a Word file is, by its own settings or those of its styles. */
function rolesOf(office) {
  const styles = new Map()
  if (office.parts.has('word/styles.xml'))
    for (const { node } of find(parse(office.text('word/styles.xml')), 'w:style'))
      styles.set(attribute(node.attributes, 'w:styleId'), node)
  return (paragraph) => {
    let look = child(paragraph, 'w:pPr')
    let style = styles.get(value(look, 'w:pStyle'))
    for (let depth = 0; depth < 12; depth++) {
      const name = value(style, 'w:name') ?? ''
      if (/^(?:sub)?title$/i.test(name)) return 'title'
      if (/^heading \d/i.test(name) || Number(value(look, 'w:outlineLvl') ?? 9) < 9)
        return 'heading'
      const list = child(look, 'w:numPr')
      if (list) return value(list, 'w:numId') === '0' ? 'text' : 'bullet'
      if (!style) return 'text'
      look = child(style, 'w:pPr')
      style = styles.get(value(style, 'w:basedOn'))
    }
    return 'text'
  }
}

function numberLookOf(paragraph) {
  const look = child(paragraph, 'w:pPr')
  const list = child(look, 'w:numPr')
  return {
    pStyle: value(look, 'w:pStyle'),
    outlineLvl: value(look, 'w:outlineLvl'),
    numId: value(list, 'w:numId'),
    ilvl: value(list, 'w:ilvl'),
  }
}

const numbering = (text) => /^[^\p{L}]*/u.exec(text)[0].replace(/\d+/g, '0')

/** The paragraphs of a role, the nearest above first. */
function nearest(role, body, end, roleOf) {
  const fits = (node) =>
    node.name === 'w:p' && textOf(node, WORD).trim() !== '' && roleOf(node) === role
  const above = body.children.slice(0, end).filter(fits).toReversed()
  return [...above, ...body.children.slice(end).filter(fits)]
}

/** The nearest paragraph of the same role, and with the same kind of number if there is one. */
function modelFor(role, text, body, end, { roleOf, untyped }) {
  const all = nearest(role, body, end, roleOf)
  if (role === 'heading')
    return all.find((node) => numbering(textOf(node, WORD)) === numbering(text)) ?? all[0]
  const item =
    role === 'text' &&
    nearest('bullet', body, end, roleOf).find((node) => untyped(node, text) !== text)
  return item || all[0]
}

function add(roots, { add: given, after, before }, kind, word = {}) {
  const { roleOf, untyped, track } = word
  if (after !== undefined && before !== undefined) throw new Error('Give after or before, not both')
  const list = Array.isArray(given) ? given : [given]
  const anchor =
    (after ?? before) === undefined ? undefined : paragraphNamed(roots, after ?? before, kind)
  const body = child(child(roots[0], 'w:document'), 'w:body')
  const section = body?.children.findLastIndex(({ name }) => name === 'w:sectPr') ?? -1
  const last = section < 0 ? body?.children.length : section
  const outer = body?.children.findIndex(
    (node) => node === anchor?.node || anchor?.parents.includes(node),
  )
  const end = anchor && outer >= 0 ? outer + 1 : last
  const headings = new Set()
  const made = list.flatMap((one) => {
    const { like, table, toc, ...texts } =
      typeof one !== 'string' ? one : anchor ? { text: one, like: after ?? before } : { text: one }
    if (toc) {
      if (kind !== WORD) throw new Error('Only a Word file takes a table of contents')
      return word.contents(typeof toc === 'string' ? toc : '目次')
    }
    if (table) {
      if (kind !== WORD)
        throw new Error('For a table on a slide use { table: [[…]], slide: 4 } or addSlide')
      if (!Array.isArray(table) || !table.length || !table.every(Array.isArray))
        throw new Error('table must be an array of rows')
      return [tableLike(roots, table, like), element('w:p')]
    }
    const [[role, text] = [], ...more] = Object.entries(texts)
    if (
      typeof text !== 'string' ||
      more.length > 0 ||
      !['heading', 'text', 'bullet'].includes(role)
    )
      throw new Error('add takes { heading }, { text }, { bullet }, { table } or { toc: true }')
    let model = like === undefined ? undefined : paragraphNamed(roots, like, kind).node
    if (!model && kind === SLIDES) model = anchor?.node
    if (!model) model = modelFor(role, text, body, end, word)
    let mark = ''
    if (!model && role === 'heading')
      throw new Error(
        'No paragraph is set as a heading in this file. Name one that looks like a heading with like',
      )
    if (!model && role === 'bullet') {
      model = modelFor('text', text, body, end, word)
      mark = '・'
    }
    const lines = text
      .split('\n')
      .map((line) =>
        paragraphLike(
          model ?? element('w:p'),
          mark + (kind === WORD && model ? untyped(model, line) : line),
          kind,
        ),
      )
    if (kind === WORD && (role === 'heading' || roleOf(model ?? lines[0]) === 'heading'))
      for (const line of lines) headings.add(line)
    return lines
  })
  if (track) for (const node of made) track.added(node)
  if (!anchor && kind !== WORD) throw new Error('Name the text to add it after or before')
  if (anchor) {
    const table = anchor.parents.find(({ name }) => name === `${kind.prefix}:tbl`)
    if (table && made.some(({ name }) => name === 'w:tbl'))
      throw new Error('A table cannot go inside a table. Name a text outside of it')
    const { list: siblings, index } = place(anchor)
    const to = after === undefined ? index : index + 1
    const inList = (node) => node?.name === 'w:p' && roleOf(node) === 'bullet'
    if (headings.size > 0 && inList(siblings[to - 1]) && inList(siblings[to]))
      throw new Error(
        `A heading here would split a list: ${short(textOf(siblings[to - 1], kind))} is followed by ${short(textOf(siblings[to], kind))}. Leave out after to add at the end of the document`,
      )
    siblings.splice(to, 0, ...made)
    return
  }
  body.children.splice(last, 0, ...made)
}

function addRows(roots, { addRows: rows, afterRow }, kind, track) {
  if (!Array.isArray(rows) || !rows.every(Array.isArray))
    throw new Error('addRows must be an array of rows')
  const found = rowNamed(roots, afterRow, kind)
  const { list, index } = place(found)
  const made = rows.map((row) => rowLike(found.node, row, kind))
  if (track) for (const row of made) track.added(row)
  list.splice(index + 1, 0, ...made)
  if (kind !== SLIDES) return
  const height = Number(attribute(found.node.attributes, 'h') ?? 0) * rows.length
  const frame = found.parents.find(({ name }) => name === 'p:graphicFrame')
  const size = child(child(frame, 'p:xfrm'), 'a:ext')
  if (size)
    size.attributes = size.attributes.replace(
      /(\scy=")(\d+)/,
      (_, start, value) => start + (Number(value) + height),
    )
}

const RANGES = ['w:bookmarkStart', 'w:bookmarkEnd', 'w:commentRangeStart', 'w:commentRangeEnd']

/** The marks in a paragraph of ranges that begin or end outside of it. */
function openMarks(paragraph) {
  const marks = RANGES.flatMap((name) => [...find(paragraph, name)].map(({ node }) => node))
  const range = ({ name, attributes }) =>
    `${name.replace(/(?:Start|End)$/, '')} ${attribute(attributes, 'w:id')}`
  return marks.filter((one) => marks.filter((other) => range(other) === range(one)).length === 1)
}

function remove(roots, text, kind, track) {
  const found = paragraphNamed(roots, text, kind)
  if (track) {
    track.removed(found.node)
    return
  }
  const { list, index } = place(found)
  const parent = found.parents.at(-1)
  const alone = list.filter(({ name }) => name === `${kind.prefix}:p`).length === 1
  const needed = alone && ['w:tc', 'w:sdtContent', 'a:txBody', 'p:txBody'].includes(parent.name)
  const section = child(child(found.node, 'w:pPr'), 'w:sectPr')
  if (needed || section) {
    list[index] = paragraphLike(found.node, '', kind)
    list[index].children.push(...openMarks(found.node))
  } else list.splice(index, 1, ...openMarks(found.node))
  if (section) child(list[index], 'w:pPr').children.push(section)
}

const notes = []
const MOST_LINES = 12

/** Tells the author of a change where it went, who otherwise only assumes it. */
function note(before, after, shown = after) {
  if (before.length === after.length) {
    const lines = shown.filter((_, i) => after[i] !== before[i])
    if (lines.length > 0) notes.push({ changed: lines.length, lines: lines.slice(0, MOST_LINES) })
    return
  }
  const [start, end] = shared(before, after)
  const lines = shown.slice(start, after.length - end)
  const removed = before.slice(start, before.length - end)
  notes.push({
    below: shown[start - 1] ?? 'the start',
    ...(removed.length > 0 && { removed: removed.slice(0, MOST_LINES) }),
    ...(lines.length > 0 && { added: lines.slice(0, MOST_LINES) }),
    above: shown[after.length - end] ?? 'the end',
  })
}

/** Paragraphs as lines, and each row of a table as one line with its cells. */
function linesOf(root, kind, labelOf = () => '') {
  const lines = []
  let table
  for (const { node, parents } of paragraphsOf(root, kind)) {
    const text = textOf(node, kind)
    const shown = labelOf(node) + text
    const row = parents.find(({ name }) => name === `${kind.prefix}:tr`)
    if (!row) {
      if (text.trim()) lines.push(shown)
      continue
    }
    const cells = row.children.filter(({ name }) => name === `${kind.prefix}:tc`)
    if (table?.row !== row) lines.push((table = { row, texts: cells.map(() => '') }))
    table.texts[cells.findIndex((cell) => parents.includes(cell))] += shown
  }
  return lines.map((line) => (typeof line === 'string' ? line : `| ${line.texts.join(' | ')} |`))
}

/** What the changes made so far did, for the result of the code. */
export function withNotes(result) {
  const changes = notes.splice(0)
  if (changes.length === 0) return result
  const named = result !== null && typeof result === 'object' && !Array.isArray(result)
  return { ...(named ? result : result === undefined ? {} : { result }), changes }
}

function editText(roots, change, kind, word) {
  const before = roots.map((root) => linesOf(root, kind))
  applyText(roots, change, kind, word)
  for (const [i, root] of roots.entries()) note(before[i], linesOf(root, kind), word?.shown(root))
}

function applyText(roots, change, kind, word) {
  const track = word?.track
  const name = kindOf(change, CHANGES)
  if (name === 'replace') replaceText(roots, change, kind, word)
  else if (name === 'add') add(roots, change, kind, word)
  else if (name === 'addRows') addRows(roots, change, kind, track)
  else if (name === 'delete') remove(roots, change.delete, kind, track)
  else if (name === 'deleteRow') {
    const found = rowNamed(roots, change.deleteRow, kind)
    const { list, index } = place(found)
    if (list.filter((one) => one.name === found.node.name).length === 1)
      throw new Error('This is the only row of its table')
    if (track) track.removed(found.node)
    else list.splice(index, 1)
  } else if (name === 'deleteTable') {
    const { parents } = rowNamed(roots, change.deleteTable, kind)
    const at = parents.findIndex((one) => one.name === (kind === WORD ? 'w:tbl' : 'p:graphicFrame'))
    if (track) for (const row of find(parents[at], 'w:tr', ['w:tr'])) track.removed(row.node)
    else {
      const siblings = parents[at - 1].children
      siblings.splice(siblings.indexOf(parents[at]), 1)
    }
  } else {
    const { node } = paragraphNamed(roots, change.format, kind)
    for (const run of find(node, `${kind.prefix}:r`, [`${kind.prefix}:p`])) {
      const before = child(run.node, `${kind.prefix}:rPr`)
      const old = before && copy(before)
      formatRun(run.node, change, kind)
      track?.formatted(run.node, old)
    }
    notes.push({ formatted: textOf(node, kind) })
  }
}

function checkChanges(changes) {
  if (!Array.isArray(changes) || changes.length === 0)
    throw new Error('Give the changes as an array')
}

const tracksChanges = (office) => {
  const tag = /<w:trackRevisions\b[^>]*>/.exec(office.text('word/settings.xml') ?? '')?.[0]
  return tag !== undefined && !['0', 'false', 'off'].includes(attribute(tag, 'w:val'))
}

/**
 * Changes the text and tables of a Word file in place and keeps everything else. Changes are
 * tracked when asked, and when the file itself says to.
 */
export async function editWord(bytes, changes, { track, ...unknown } = {}) {
  if (Object.keys(unknown).length > 0) throw new Error('The only option of editWord is track')
  checkChanges(changes)
  const office = openPackage(new Uint8Array(bytes))
  if (!office.parts.has(DOCUMENT)) throw new Error('editWord needs the bytes of a .docx file')
  const names = [
    DOCUMENT,
    ...[...office.parts.keys()].filter((name) =>
      /^word\/(?:header|footer|footnotes|endnotes)\d*\.xml$/.test(name),
    ),
  ]
  const roots = names.map((name) => parse(office.text(name)))
  const outline = outlineOf({ read: (name) => (office.parts.has(name) ? office.text(name) : '') })
  const word = {
    roleOf: rolesOf(office),
    untyped: (paragraph, text) => outline.untyped(numberLookOf(paragraph), text),
    shown(root) {
      const next = outline.counter()
      return linesOf(root, WORD, (node) => {
        const { label, bullet } = next(numberLookOf(node))
        return label && !bullet ? `⟨${label}⟩ ` : ''
      })
    },
    contents(title) {
      const next = outline.counter()
      const headings = paragraphsOf(roots[0], WORD).flatMap(({ node }) => {
        const { heading, label, bullet } = next(numberLookOf(node))
        const isListed = heading && word.roleOf(node) === 'heading' && textOf(node, WORD).trim()
        return isListed ? [{ node, level: heading, label: bullet ? '' : label }] : []
      })
      notes.push({
        contents:
          'Word fills in the page numbers when it opens the file, and may ask whether to update the fields',
      })
      return tableOfContents(office, roots[0], headings, title)
    },
    track: (track ?? tracksChanges(office)) ? tracker(roots) : undefined,
  }
  for (const change of changes) {
    const name = kindOf(change, { ...CHANGES, ...WORD_CHANGES })
    if (name === 'comment') {
      if (typeof change.comment !== 'string' || change.comment === '')
        throw new Error('comment must be the text of the comment')
      const { node } = paragraphNamed(roots, textNamed(change.on, 'on'), WORD)
      if (!textOf(node, WORD).includes(change.on))
        throw new Error('on must be a text within one paragraph')
      addComment(office, roots, node, change)
      notes.push({ comment: change.comment, on: change.on })
    } else if (name === 'deleteComment')
      notes.push({ deletedComments: deleteComments(office, roots, change.deleteComment) })
    else if (name === 'acceptChanges') {
      acceptChanges(roots)
      notes.push({ acceptedChanges: true })
    } else if (name === 'pageNumbers') {
      addPageNumbers(office, names, roots)
      notes.push({ pageNumbers: 'at the bottom of each page' })
    } else if (name === 'header' || name === 'footer') {
      addMarginText(office, names, roots, name, textNamed(change[name], name))
      notes.push({ [name]: change[name] })
    } else editText(roots, change, WORD, word)
  }
  if (word.track) notes.push({ tracked: true })
  for (const [i, name] of names.entries()) office.parts.set(name, write(roots[i]))
  return writeZip(office.parts)
}

function openDeck(bytes) {
  const office = openPackage(new Uint8Array(bytes))
  if (!office.parts.has(PRESENTATION)) throw new Error('editSlides needs the bytes of a .pptx file')
  const trees = new Map()
  const tree = (name) => {
    if (!trees.has(name)) trees.set(name, parse(office.text(name)))
    return trees.get(name)
  }
  const list = () => {
    const targets = office.targets(PRESENTATION)
    const xml = /<p:sldIdLst>[\s\S]*?<\/p:sldIdLst>/.exec(office.text(PRESENTATION))?.[0] ?? ''
    return [...xml.matchAll(/<p:sldId\b[^>]*>/g)].map(([tag]) => ({
      tag,
      id: attribute(tag, 'id'),
      link: attribute(tag, 'r:id'),
      path: targets.get(attribute(tag, 'r:id')),
    }))
  }
  const at = (number, name) => {
    const slides = list()
    const slide = Number.isInteger(number) ? slides[number - 1] : undefined
    if (!slide) throw new Error(`${name} must be a slide number from 1 to ${slides.length}`)
    return slide
  }
  return { office, trees, tree, list, at }
}

const placeholder = (shape) => {
  const [found] = find(shape, 'p:ph')
  return found && (attribute(found.node.attributes, 'type') ?? 'body')
}
const isTitle = (shape) => ['title', 'ctrTitle'].includes(placeholder(shape))
const isBody = (shape) => ['body', 'subTitle', 'obj'].includes(placeholder(shape))

function setLines(shape, lines) {
  const body = child(shape, 'p:txBody')
  const written = paragraphsOf(body, SLIDES).filter(({ node }) => textOf(node, SLIDES).trim())
  const model = written[0]?.node ?? paragraphsOf(body, SLIDES)[0]?.node ?? element('a:p')
  body.children = [
    ...body.children.filter(({ name }) => name !== 'a:p'),
    ...lines.map((line) => paragraphLike(model, line, SLIDES)),
  ]
}

function addSlide(deck, { addSlide: given, like, after }) {
  const { office } = deck
  const { title, body = [], table, ...rest } = given ?? {}
  const lines = table ? [''] : Array.isArray(body) ? body : [body]
  if (
    typeof title !== 'string' ||
    Object.keys(rest).length > 0 ||
    !lines.every((line) => typeof line === 'string')
  )
    throw new Error('addSlide takes { title: "…", body: ["…"] } or { title: "…", table: [["…"]] }')
  const slides = deck.list()
  const shapesOf = ({ path }) => [...find(deck.tree(path), 'p:sp')].map(({ node }) => node)
  const fits = (slide) =>
    shapesOf(slide).some(isTitle) && (lines.length === 0 || table || shapesOf(slide).some(isBody))
  const isCover = (slide) => shapesOf(slide).some((shape) => placeholder(shape) === 'ctrTitle')
  const named = like === undefined ? undefined : deck.at(like, 'like')
  const model =
    named && fits(named)
      ? named
      : (slides.findLast((slide) => fits(slide) && !isCover(slide)) ?? slides.findLast(fits))
  if (!model) throw new Error('No slide has both a title and a body text to copy the design of')
  const previous = after === undefined ? slides.at(-1) : deck.at(after, 'after')
  const pictures = (path) =>
    [...office.targets(path).values()].filter((target) => /\/media\//.test(target))
  const shared = (target) => slides.filter(({ path }) => pictures(path).includes(target)).length > 1
  const slide = copy(deck.tree(model.path))
  const targets = office.targets(model.path)
  const shapes = [...find(slide, 'p:spTree')][0].node
  const bodyShape = shapes.children.find((one) => one.name === 'p:sp' && isBody(one))
  shapes.children = shapes.children.filter((one) => {
    if (['p:nvGrpSpPr', 'p:grpSpPr'].includes(one.name) || typeof one === 'string') return true
    if (one.name === 'p:sp') return isTitle(one) || (one === bodyShape && lines.length > 0)
    const [picture] = one.name === 'p:pic' ? find(one, 'a:blip') : []
    return picture && shared(targets.get(attribute(picture.node.attributes, 'r:embed')))
  })
  for (const shape of shapes.children)
    if (shape.name === 'p:sp') setLines(shape, isTitle(shape) ? [title] : lines)
  const page = child(slide, 'p:sld')
  page.children = page.children.filter(({ name }) => name !== 'p:timing')
  const path = office.free('ppt/slides/slide', '.xml')
  office.parts.set(path, write(slide))
  office.parts.set(
    office.relsOf(path),
    office
      .text(office.relsOf(model.path))
      .replace(/<Relationship\b[^>]*\/>/g, (tag) =>
        /\/(?:notesSlide|comments)$/.test(attribute(tag, 'Type')) ? '' : tag,
      ),
  )
  office.declare(
    `<Override PartName="/${path}" ContentType="${CONTENT}.presentationml.slide+xml"/>`,
  )
  const link = office.relate(PRESENTATION, 'slide', `/${path}`)
  const id = Math.max(255, ...slides.map((one) => Number(one.id))) + 1
  office.parts.set(
    PRESENTATION,
    office
      .text(PRESENTATION)
      .replace(
        previous.tag,
        (tag) => `${tag}<p:sldId xmlns:r="${OFFICE}" id="${id}" r:id="${link}"/>`,
      )
      .replace(
        new RegExp(`<p14:sldId\\s+id="${previous.id}"\\s*/>`),
        (tag) => `${tag}<p14:sldId id="${id}"/>`,
      ),
  )
  if (table) placeTable(deck, path, table)
}

function placeTable(deck, path, table) {
  if (!putTable(deck, path, table, isBody))
    notes.push({ warning: 'The table is taller than its place. Split it over two slides' })
}

function setNotes(deck, path, text) {
  if (typeof text !== 'string') throw new Error('notes must be the text of the notes')
  const [body] = [...find(deck.tree(notesOf(deck, path)), 'p:sp')].filter(({ node }) =>
    isBody(node),
  )
  if (!body) throw new Error('The notes of this slide have no place for text')
  setLines(body.node, text.split('\n'))
}

function deleteSlide(deck, number) {
  const { office } = deck
  const slide = deck.at(number, 'deleteSlide')
  if (deck.list().length === 1) throw new Error('This is the only slide')
  for (const [link, part] of office.targets(slide.path))
    if (/\/notesSlides\//.test(part)) office.remove(slide.path, link, part)
  office.parts.set(
    PRESENTATION,
    office
      .text(PRESENTATION)
      .replace(slide.tag, '')
      .replace(new RegExp(`<p14:sldId\\s+id="${slide.id}"\\s*/>`), ''),
  )
  office.remove(PRESENTATION, slide.link, slide.path)
  deck.trees.delete(slide.path)
}

function moveSlide(deck, { moveSlide: from, to }) {
  const slide = deck.at(from, 'moveSlide')
  deck.at(to, 'to')
  const tags = deck.list().map(({ tag }) => tag)
  tags.splice(from - 1, 1)
  tags.splice(to - 1, 0, slide.tag)
  const { office } = deck
  office.parts.set(
    PRESENTATION,
    office
      .text(PRESENTATION)
      .replace(/(<p:sldIdLst>)[\s\S]*?(<\/p:sldIdLst>)/, (_, a, b) => a + tags.join('') + b),
  )
}

/** Changes the text, tables and slides of a PowerPoint file in place and keeps everything else. */
export async function editSlides(bytes, changes) {
  checkChanges(changes)
  const deck = openDeck(bytes)
  const flush = () => {
    for (const [name, root] of deck.trees) deck.office.parts.set(name, write(root))
  }
  for (const change of changes) {
    const name = kindOf(change, { ...CHANGES, ...SLIDE_CHANGES })
    if (name === 'addSlide') addSlide(deck, change)
    else if (name === 'deleteSlide') deleteSlide(deck, change.deleteSlide)
    else if (name === 'moveSlide') moveSlide(deck, change)
    else if (name === 'table' || name === 'notes') {
      const { path } = deck.at(change.slide, 'slide')
      if (name === 'notes') setNotes(deck, path, change.notes)
      else {
        const before = linesOf(deck.tree(path), SLIDES)
        placeTable(deck, path, change.table)
        note(before, linesOf(deck.tree(path), SLIDES))
      }
      if (name === 'notes') notes.push({ notes: change.notes, slide: change.slide })
    } else {
      const slides = change.slide === undefined ? deck.list() : [deck.at(change.slide, 'slide')]
      const notes = slides.flatMap(({ path }) =>
        [...deck.office.targets(path).values()].filter((part) => /\/notesSlides\//.test(part)),
      )
      const parts = [...slides.map(({ path }) => path), ...notes]
      editText(parts.map(deck.tree), change, SLIDES)
    }
    flush()
    if (name.endsWith('Slide'))
      notes.push({
        slides: deck.list().map(({ path }) => linesOf(deck.tree(path), SLIDES)[0] ?? ''),
      })
  }
  return writeZip(deck.office.parts)
}

function lookOf(file) {
  const main = /\.docx$/i.test(file?.filename)
    ? DOCUMENT
    : /\.pptx$/i.test(file?.filename)
      ? PRESENTATION
      : undefined
  if (!main || !(file.bytes instanceof Uint8Array)) return undefined
  try {
    const office = openPackage(file.bytes)
    if (!office.parts.has(main)) return undefined
    const kind = main === DOCUMENT ? WORD : SLIDES
    const names = [...office.parts.keys()]
    const pages =
      kind === WORD ? [DOCUMENT] : names.filter((name) => /^ppt\/slides\/[^/]+\.xml$/.test(name))
    const xml = pages.map((name) => office.text(name)).join('')
    const count = (pattern) => names.filter((name) => pattern.test(name)).length
    return {
      filename: file.filename,
      main,
      lines: new Set(
        pages.flatMap((name) =>
          paragraphsOf(parse(office.text(name)), kind)
            .map(({ node }) => textOf(node, kind).trim())
            .filter(Boolean),
        ),
      ),
      looks: {
        'headers and footers': count(/^word\/(?:header|footer)\d*\.xml$/),
        images: count(/\/media\//),
        notes: count(/^ppt\/notesSlides\/[^/]+\.xml$/),
        'text styles': new Set(xml.match(/<w:pStyle\b[^>]*>/g)).size,
        comments: (office.text('word/comments.xml') ?? '').split('<w:comment ').length - 1,
        'tracked changes': /<w:(?:ins|del)\s/.test(xml) ? 1 : 0,
        'colored text': /<w:color w:val="(?!auto)/.test(xml) ? 1 : 0,
      },
    }
  } catch {
    return undefined
  }
}

const SAME_DOCUMENT = 0.6

/** A document made again from its text looks complete to its author, but has lost its design. */
export function refuseRebuilt(inputs, outputs) {
  if (notes.length > 0) return
  const read = (files) => files.map(lookOf).filter((look) => look !== undefined)
  const made = read(outputs.filter((file) => file?.redesigned !== true))
  if (made.length === 0) return
  for (const input of read(inputs))
    for (const output of made) {
      if (output.main !== input.main || input.lines.size === 0) continue
      const kept = [...input.lines].filter((line) => output.lines.has(line)).length
      if (kept / input.lines.size < SAME_DOCUMENT) continue
      const lost = Object.keys(input.looks).filter((look) => output.looks[look] < input.looks[look])
      if (lost.length > 0)
        throw new Error(
          `${output.filename} lost these parts of ${input.filename}: ${lost.join(', ')}. Change the original with ${input.main === DOCUMENT ? 'editWord' : 'editSlides'}(file.bytes, changes) from "office-edit" instead of making it again. Only if the user asked for a new design or to remove these parts, add redesigned: true to the file.`,
        )
    }
}
