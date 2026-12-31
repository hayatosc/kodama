import pdfmake from './pdfmake.cjs'
import bold from './noto-sans-jp-bold.bin'
import regular from './noto-sans-jp-regular.bin'

pdfmake.addVirtualFileSystem({
  'regular.ttf': { data: new Uint8Array(regular) },
  'bold.ttf': { data: new Uint8Array(bold) },
})
pdfmake.addFonts({
  NotoSansJP: {
    normal: 'regular.ttf',
    bold: 'bold.ttf',
    italics: 'regular.ttf',
    bolditalics: 'bold.ttf',
  },
})

const DEFAULT_STYLE = { font: 'NotoSansJP', fontSize: 11, lineHeight: 1.4 }
const SMALLEST_TEXT = 8
const SMALLEST_PAGE_MARGIN = 28
/** Tighter spacing first, and smaller text only when that is not enough. */
const TIGHTER = [
  { space: 1, text: 1 },
  { space: 0.7, text: 1 },
  { space: 0.45, text: 1 },
  { space: 0.45, text: 0.92 },
  { space: 0.4, text: 0.85 },
  { space: 0.35, text: 0.78 },
  { space: 0.3, text: 0.72 },
]

const shrunk = (value, by) =>
  typeof value === 'number'
    ? value * by
    : Array.isArray(value)
      ? value.map((one) => shrunk(one, by))
      : value

const isPlain = (value) => [Object.prototype, null].includes(Object.getPrototypeOf(value))

/** Copies the definition too, since pdfmake writes into the one it is given. */
function tightened(node, level) {
  if (Array.isArray(node)) return node.map((one) => tightened(one, level))
  if (node === null || typeof node !== 'object' || !isPlain(node)) return node
  const { space, text } = level
  const copy = Object.fromEntries(
    Object.entries(node).map(([key, value]) => {
      if (key === 'fontSize' && typeof value === 'number')
        return [key, Math.max(Math.min(value, SMALLEST_TEXT), value * text)]
      if (key === 'lineHeight' && typeof value === 'number') return [key, 1 + (value - 1) * space]
      if (/^(?:margin|marginTop|marginBottom|heights)$/.test(key))
        return [key, shrunk(value, space)]
      return [key, key === 'layout' ? value : tightened(value, level)]
    }),
  )
  if (copy.table && space < 1 && typeof copy.layout !== 'string') {
    const given = copy.layout ?? {}
    const padding = (side) => (i, table) => (given[side]?.(i, table) ?? 2) * space
    copy.layout = {
      ...given,
      paddingTop: padding('paddingTop'),
      paddingBottom: padding('paddingBottom'),
    }
  }
  return copy
}

/** pdfmake fails without a reason when a table has more columns than widths. */
function withAllWidths(node) {
  if (Array.isArray(node)) return node.map(withAllWidths)
  if (node === null || typeof node !== 'object' || !isPlain(node)) return node
  const copy = Object.fromEntries(
    Object.entries(node).map(([key, value]) => [
      key,
      key === 'layout' ? value : withAllWidths(value),
    ]),
  )
  const { widths, body } = copy
  const columns = Array.isArray(body?.[0]) ? body[0].length : 0
  if (Array.isArray(widths) && widths.length > 0 && widths.length < columns)
    copy.widths = Array.from({ length: columns }, (_, i) => widths[i] ?? widths.at(-1))
  return copy
}

async function render(definition, level) {
  const styled = { ...definition, defaultStyle: { ...DEFAULT_STYLE, ...definition.defaultStyle } }
  const { pageMargins, ...rest } = styled
  const narrower = (side) => Math.max(Math.min(side, SMALLEST_PAGE_MARGIN), side * level.space)
  const given = pageMargins ?? 40
  const margins =
    level.space === 1 ? pageMargins : Array.isArray(given) ? given.map(narrower) : narrower(given)
  const document = pdfmake.createPdf({
    ...tightened(rest, level),
    ...(margins !== undefined && { pageMargins: margins }),
  })
  return new Uint8Array(await document.getBuffer())
}

const pageCount = (bytes) =>
  [...new TextDecoder('latin1').decode(bytes).matchAll(/\/Type \/Page\b/g)].length

/** With `pages`, the document is tightened until it has at most that many. */
export async function createPdf(given, { pages = Infinity } = {}) {
  const definition = withAllWidths(given)
  for (const level of TIGHTER) {
    const bytes = await render(definition, level)
    if (pages === Infinity || pageCount(bytes) <= pages) return bytes
  }
  throw new Error(
    `This does not fit on ${pages} page${pages === 1 ? '' : 's'}, even with text of ${SMALLEST_TEXT} pt. Leave something out, use columns or landscape, or tell the user`,
  )
}
