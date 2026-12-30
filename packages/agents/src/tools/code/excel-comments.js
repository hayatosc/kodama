import { columnLetters, columnNumber } from 'excel-formulas'
import { attribute, CONTENT, escapeXml, OFFICE, unescapeXml, XML } from 'office-package'

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const AUTHOR = 'Kodama'
const COMMENT = /<(comment|threadedComment)\b[^>]*>[\s\S]*?<\/\1>/g
/** The names of these parts begin differently from one program to another. */
export const SHAPE = /<((?:\w+:)?shape)\b[^>]*>[\s\S]*?<\/\1>/g
const AFTER_LEGACY_DRAWING =
  /<(?:legacyDrawingHF|drawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b|<\/worksheet>/
const NAMES =
  'xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"'
const LETTERS_IN_NOTE = 24

const cellOf = (block) => attribute(/^<[^>]*>/.exec(block)[0], 'ref')

/** The cell that the box of a comment belongs to; other shapes have none. */
export function noteCell(shape) {
  if (!/ObjectType="Note"/.test(shape)) return undefined
  const [row, column] = ['Row', 'Column'].map((name) =>
    Number(new RegExp(`<(?:\\w+:)?${name}>\\s*(\\d+)`).exec(shape)?.[1]),
  )
  return { row: row + 1, column: column + 1 }
}

function partsOf(office, sheet) {
  const found = [...office.targets(sheet.path)].map(([id, part]) => ({
    id,
    part,
    xml: office.text(part) ?? '',
  }))
  return {
    comments: found.find(({ xml }) => /<comments\b/.test(xml)),
    threads: found.find(({ xml }) => /<ThreadedComments\b/.test(xml)),
    boxes: found.find(
      ({ id, part }) =>
        /\.vml$/i.test(part) &&
        id === attribute(/<legacyDrawing\b[^>]*>/.exec(sheet.head + sheet.tail)?.[0] ?? '', 'r:id'),
    ),
  }
}

export function deleteComments(office, sheet, which) {
  const { comments, threads, boxes } = partsOf(office, sheet)
  const cells = new Set(
    [comments, threads].flatMap((one) => one?.xml.match(COMMENT) ?? []).map(cellOf),
  )
  if (cells.size === 0) throw new Error(`${sheet.name} has no comments`)
  const gone = which === true ? [...cells] : [which].flat()
  const missing = gone.find((cell) => !cells.has(cell))
  if (missing !== undefined)
    throw new Error(`${missing} has no comment. These cells have one: ${[...cells].join(', ')}`)
  const left = cells.size - new Set(gone).size
  for (const one of [comments, threads]) {
    if (!one) continue
    if (left === 0) office.remove(sheet.path, one.id, one.part)
    else
      office.parts.set(
        one.part,
        one.xml.replace(COMMENT, (block) => (gone.includes(cellOf(block)) ? '' : block)),
      )
  }
  if (!boxes) return
  const xml = boxes.xml.replace(SHAPE, (shape) => {
    const cell = noteCell(shape)
    return cell && gone.includes(`${columnLetters(cell.column)}${cell.row}`) ? '' : shape
  })
  if (/<(?:\w+:)?shape\b/.test(xml)) office.parts.set(boxes.part, xml)
  else {
    office.remove(sheet.path, boxes.id, boxes.part)
    sheet.tail = sheet.tail.replace(/<legacyDrawing\b[^>]*?(?:\/>|>\s*<\/legacyDrawing>)/, '')
  }
}

function box({ row, column }, text, id) {
  const lines = text
    .split('\n')
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / (LETTERS_IN_NOTE / 2))), 1)
  const bottom = row + Math.max(3, lines)
  return `<v:shape ${NAMES} id="_x0000_s${id}" type="#_x0000_t202" style="position:absolute;visibility:hidden" fillcolor="#ffffe1" o:insetmode="auto"><v:fill color2="#ffffe1"/><v:shadow on="t" color="black" obscured="t"/><v:path o:connecttype="none"/><v:textbox style="mso-direction-alt:auto"/><x:ClientData ObjectType="Note"><x:MoveWithCells/><x:SizeWithCells/><x:Anchor>${column}, 15, ${row - 1}, 4, ${column + 3}, 15, ${bottom}, 4</x:Anchor><x:AutoFill>False</x:AutoFill><x:Row>${row - 1}</x:Row><x:Column>${column - 1}</x:Column></x:ClientData></v:shape>`
}

function newBoxes(office, sheet) {
  const part = office.free('xl/drawings/vmlDrawing', '.vml')
  if (!/Extension="vml"/i.test(office.text('[Content_Types].xml')))
    office.declare(`<Default Extension="vml" ContentType="${CONTENT}.vmlDrawing"/>`)
  const id = office.relate(sheet.path, 'vmlDrawing', `/${part}`)
  sheet.tail = sheet.tail.replace(
    AFTER_LEGACY_DRAWING,
    (next) => `<legacyDrawing xmlns:r="${OFFICE}" r:id="${id}"/>${next}`,
  )
  return {
    part,
    xml: `<xml ${NAMES}><o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="1"/></o:shapelayout><v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype></xml>`,
  }
}

function newComments(office, sheet) {
  const part = office.free('xl/comments', '.xml')
  office.declare(
    `<Override PartName="/${part}" ContentType="${CONTENT}.spreadsheetml.comments+xml"/>`,
  )
  office.relate(sheet.path, 'comments', `/${part}`)
  return {
    part,
    xml: `${XML}<comments xmlns="${MAIN}"><authors></authors><commentList></commentList></comments>`,
  }
}

const place = (name) => {
  const [, letters, row] = /^([A-Z]{1,3})([1-9]\d*)$/.exec(name) ?? []
  if (!row) throw new Error(`Write a cell such as B2, not ${name}`)
  return { row: Number(row), column: columnNumber(letters) }
}

export function addComments(office, sheet, given) {
  const wanted = Object.entries(given)
  if (wanted.length === 0) return
  const found = partsOf(office, sheet)
  const comments = found.comments ?? newComments(office, sheet)
  const boxes = found.boxes ?? newBoxes(office, sheet)
  const taken = new Set((comments.xml.match(COMMENT) ?? []).map(cellOf))
  const authors = Array.from(comments.xml.matchAll(/<author>([\s\S]*?)<\/author>/g), ([, name]) =>
    unescapeXml(name),
  )
  const known = authors.indexOf(AUTHOR)
  const author = known < 0 ? authors.length : known
  let id = Math.max(
    1024,
    ...Array.from(boxes.xml.matchAll(/_x0000_s(\d+)"/g), ([, number]) => Number(number)),
  )
  const made = []
  const shapes = []
  for (const [cell, text] of wanted) {
    if (typeof text !== 'string' || !text.trim())
      throw new Error('comments takes the text for each cell, such as { B3: "要確認" }')
    if (taken.has(cell))
      throw new Error(`${cell} already has a comment. To replace it, name it in deleteComments too`)
    shapes.push(box(place(cell), text, ++id))
    made.push(
      `<comment ref="${cell}" authorId="${author}"><text><t xml:space="preserve">${escapeXml(text)}</t></text></comment>`,
    )
  }
  const all = [...(comments.xml.match(COMMENT) ?? []), ...made].sort((one, other) => {
    const [a, b] = [one, other].map((block) => place(cellOf(block)))
    return a.row - b.row || a.column - b.column
  })
  const names = [...authors, ...(known < 0 ? [AUTHOR] : [])]
  office.parts.set(
    comments.part,
    comments.xml
      .replace(
        /<authors\b[^>]*?(?:\/>|>[\s\S]*?<\/authors>)/,
        () =>
          `<authors>${names.map((name) => `<author>${escapeXml(name)}</author>`).join('')}</authors>`,
      )
      .replace(
        /<commentList\b[^>]*?(?:\/>|>[\s\S]*?<\/commentList>)/,
        () => `<commentList>${all.join('')}</commentList>`,
      ),
  )
  office.parts.set(
    boxes.part,
    boxes.xml.replace(/<\/xml>\s*$/, () => `${shapes.join('')}</xml>`),
  )
}
