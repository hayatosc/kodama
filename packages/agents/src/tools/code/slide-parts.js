import { attribute, CONTENT, DRAWING, escapeXml, OFFICE, XML } from 'office-package'
import { cellText, child, copy, element, find, parse, PRESENTATION } from 'office-tree'

const PRESENTATIONAL = 'http://schemas.openxmlformats.org/presentationml/2006/main'
const SPACES = `xmlns:a="${DRAWING}/main" xmlns:r="${OFFICE}" xmlns:p="${PRESENTATIONAL}"`
const MEDIUM_STYLE = '{5C22544A-7EE5-4342-B048-85BDC9FD1C3A}'
const POINT = 12_700
const CELL_MARGIN = 91_440
const TEXT_SIZES = [18, 16, 14, 12]
const BODY_INDEX = '1'
const QUANTITY = /^[¥￥$△▲+-]*\d[\d,.]*\s*(?:%|％|[^\d\s]{0,3})$/

/** Counts a wide letter as two halves of the text size. */
const halves = (text) => [...text].reduce((sum, one) => sum + (one > '\u2e7f' ? 2 : 1), 0)

const nodesOf = (xml) => parse(xml).children

function boxOf(shape) {
  const place = child(child(shape, 'p:spPr'), 'a:xfrm')
  const [start, size] = [child(place, 'a:off'), child(place, 'a:ext')]
  if (!start || !size) return undefined
  const read = (node, name) => Number(attribute(node.attributes, name))
  return { x: read(start, 'x'), y: read(start, 'y'), cx: read(size, 'cx'), cy: read(size, 'cy') }
}

const relatedTo = (office, path, folder) =>
  [...office.targets(path).values()].find((target) => target.includes(`/${folder}/`))

/** A shape without a place of its own takes that of its layout, or else that of the master. */
function placeOf(deck, path, shape) {
  const own = shape && boxOf(shape)
  if (own) return own
  const holder = (node) => [...find(node, 'p:ph')][0]?.node.attributes ?? ''
  const index = shape ? (attribute(holder(shape), 'idx') ?? '0') : BODY_INDEX
  const layout = relatedTo(deck.office, path, 'slideLayouts')
  const master = layout && relatedTo(deck.office, layout, 'slideMasters')
  const shapesOf = (name) =>
    name && deck.office.parts.has(name)
      ? [...find(deck.tree(name), 'p:sp')].map(({ node }) => node)
      : []
  const inLayout = shapesOf(layout).find((one) => attribute(holder(one), 'idx') === index)
  const inMaster = shapesOf(master).find((one) => attribute(holder(one), 'type') === 'body')
  const found = (inLayout && boxOf(inLayout)) || (inMaster && boxOf(inMaster))
  if (found) return found
  const size = /<p:sldSz\b[^>]*>/.exec(deck.office.text(PRESENTATION))?.[0] ?? ''
  const [width, height] = [
    Number(attribute(size, 'cx') ?? 9_144_000),
    Number(attribute(size, 'cy') ?? 6_858_000),
  ]
  return { x: width * 0.07, y: height * 0.27, cx: width * 0.86, cy: height * 0.62 }
}

function layoutOf(rows, box) {
  const columns = rows[0].map((_, c) => {
    const longest = Math.max(...rows.map((row) => halves(row[c])))
    return Math.min(Math.max(longest, 6), 40)
  })
  const total = columns.reduce((sum, one) => sum + one, 0)
  const widths = columns.map((one) => Math.floor((box.cx * one) / total))
  const heightsAt = (size) =>
    rows.map((row) => {
      const lines = row.map((text, c) =>
        Math.ceil((halves(text) * size * POINT) / 2 / (widths[c] - 2 * CELL_MARGIN)),
      )
      return Math.round((Math.max(1, ...lines) * 1.25 + 0.75) * size * POINT)
    })
  const height = (size) => heightsAt(size).reduce((sum, one) => sum + one, 0)
  const size = TEXT_SIZES.find((one) => height(one) <= box.cy) ?? TEXT_SIZES.at(-1)
  return { widths, heights: heightsAt(size), size, fits: height(size) <= box.cy }
}

/** Gives a new table the looks of one that the deck has: its header row, and its first row below. */
function lookLike(table, model) {
  const settings = child(model, 'a:tblPr')
  if (settings) table.children[0] = copy(settings)
  const rowsOf = (one) => one.children.filter(({ name }) => name === 'a:tr')
  const [header, body = header] = rowsOf(model)
  for (const [r, row] of rowsOf(table).entries()) {
    const source = child(r === 0 ? header : body, 'a:tc')
    const cellLook = child(source, 'a:tcPr')
    const textLook = [...find(source, 'a:rPr')][0]?.node
    for (const cell of row.children) {
      if (cellLook) cell.children = [child(cell, 'a:txBody'), copy(cellLook)]
      for (const { node } of textLook ? find(cell, 'a:rPr') : []) {
        const size = attribute(node.attributes, 'sz')
        node.attributes = `${textLook.attributes.replace(/\ssz="[^"]*"/, '')} sz="${size}"`
        node.children = copy(textLook.children)
      }
    }
  }
}

/** Puts a table in the place of the body text of a slide, or of the table it has. */
export function putTable(deck, path, given, isBody) {
  if (!Array.isArray(given) || given.length === 0 || !given.every(Array.isArray))
    throw new Error('table must be an array of rows')
  const count = Math.max(...given.map((row) => row.length))
  const rows = given.map((row) => Array.from({ length: count }, (_, i) => cellText(row[i])))
  const slide = deck.tree(path)
  const shapes = [...find(slide, 'p:spTree')][0].node
  const frame = (node) => child(node, 'a:tbl') || !find(node, 'a:tbl').next().done
  const old =
    shapes.children.find((one) => one.name === 'p:graphicFrame' && frame(one)) ??
    shapes.children.find((one) => one.name === 'p:sp' && isBody(one))
  const oldPlace = old?.name === 'p:graphicFrame' ? child(old, 'p:xfrm') : undefined
  const box = oldPlace
    ? boxOf(element('', '', [element('p:spPr', '', [{ ...oldPlace, name: 'a:xfrm' }])]))
    : placeOf(deck, path, old)
  if (oldPlace) box.cy = Math.max(box.cy, placeOf(deck, path).cy)
  const { widths, heights, size, fits } = layoutOf(rows, box)
  const known = deck
    .list()
    .flatMap((one) => [...find(deck.tree(one.path), 'a:tbl')])
    .map(({ node }) => node)
    .find((node) => child(node, 'a:tr'))
  const isQuantity = rows[0].map(
    (_, c) =>
      c > 0 &&
      rows.length > 1 &&
      rows.slice(1).some((row) => QUANTITY.test(row[c])) &&
      rows.slice(1).every((row) => QUANTITY.test(row[c]) || /^\W*$/.test(row[c])),
  )
  const isHeader = (r) => r === 0 && !known
  const cell = (text, c, r) =>
    `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${isQuantity[c] ? '<a:pPr algn="r"/>' : ''}${text ? `<a:r><a:rPr lang="ja-JP" sz="${size * 100}"${isHeader(r) ? ' b="1"><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></a:rPr>' : '/>'}<a:t>${escapeXml(text)}</a:t></a:r>` : `<a:endParaRPr lang="ja-JP" sz="${size * 100}"/>`}</a:p></a:txBody>${isHeader(r) ? '<a:tcPr anchor="ctr"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:tcPr>' : '<a:tcPr anchor="ctr"/>'}</a:tc>`
  const id =
    Math.max(
      1,
      ...Array.from(find(slide, 'p:cNvPr'), ({ node }) =>
        Number(attribute(node.attributes, 'id') ?? 0),
      ),
    ) + 1
  const [made] = nodesOf(
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${Math.round(box.x)}" y="${Math.round(box.y)}"/><a:ext cx="${widths.reduce((sum, one) => sum + one, 0)}" cy="${heights.reduce((sum, one) => sum + one, 0)}"/></p:xfrm><a:graphic><a:graphicData uri="${DRAWING}/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"><a:tableStyleId>${MEDIUM_STYLE}</a:tableStyleId></a:tblPr><a:tblGrid>${widths.map((width) => `<a:gridCol w="${width}"/>`).join('')}</a:tblGrid>${rows.map((row, r) => `<a:tr h="${heights[r]}">${row.map((text, c) => cell(text, c, r)).join('')}</a:tr>`).join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`,
  )
  if (known) {
    const [{ node: table }] = find(made, 'a:tbl')
    lookLike(table, known)
  }
  if (old) {
    shapes.children.splice(shapes.children.indexOf(old), 1, made)
    const oldId = attribute([...find(old, 'p:cNvPr')][0]?.node.attributes ?? '', 'id')
    const page = child(slide, 'p:sld')
    const timing = child(page, 'p:timing')
    const isMoved =
      timing &&
      [...find(timing, 'p:spTgt')].some(({ node }) => attribute(node.attributes, 'spid') === oldId)
    if (isMoved) page.children = page.children.filter((one) => one !== timing)
  } else shapes.children.push(made)
  return fits
}

const holder = (id, name, type, box, text) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"${type === 'sldImg' ? ' noRot="1" noChangeAspect="1"' : ''}/></p:cNvSpPr><p:nvPr><p:ph type="${type}"${type === 'body' ? ' idx="1"' : ''}/></p:nvPr></p:nvSpPr><p:spPr>${box && `<a:xfrm><a:off x="${box[0]}" y="${box[1]}"/><a:ext cx="${box[2]}" cy="${box[3]}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${type === 'sldImg' ? '<a:noFill/><a:ln w="12700"><a:solidFill><a:prstClr val="black"/></a:solidFill></a:ln>' : ''}`}</p:spPr>${text ? `<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="ja-JP"/></a:p></p:txBody>` : ''}</p:sp>`
const tree = (shapes) =>
  `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes}</p:spTree>`
const declare = (office, path, type) =>
  office.declare(`<Override PartName="/${path}" ContentType="${CONTENT}.${type}+xml"/>`)

/** Notes need a master with a theme of its own, which a file without notes may not have. */
function notesMaster(deck) {
  const { office } = deck
  const known = relatedTo(office, PRESENTATION, 'notesMasters')
  if (known) return known
  const slideMaster = relatedTo(office, PRESENTATION, 'slideMasters')
  const theme = slideMaster && relatedTo(office, slideMaster, 'theme')
  if (!theme) throw new Error('This file has no theme, so notes cannot be added')
  const path = office.free('ppt/notesMasters/notesMaster', '.xml')
  const themePath = office.free('ppt/theme/theme', '.xml')
  office.parts.set(themePath, office.text(theme))
  office.parts.set(
    path,
    `${XML}<p:notesMaster ${SPACES}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>${tree(
      holder(2, 'Slide Image', 'sldImg', [685_800, 1_143_000, 5_486_400, 3_086_100]) +
        holder(3, 'Notes', 'body', [685_800, 4_400_550, 5_486_400, 3_600_450], true),
    )}</p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/></p:notesMaster>`,
  )
  declare(office, path, 'presentationml.notesMaster')
  declare(office, themePath, 'theme')
  office.relate(path, 'theme', `/${themePath}`)
  const link = office.relate(PRESENTATION, 'notesMaster', `/${path}`)
  office.parts.set(
    PRESENTATION,
    office
      .text(PRESENTATION)
      .replace(
        /<p:(?:handoutMasterIdLst|sldIdLst)\b/,
        (next) =>
          `<p:notesMasterIdLst><p:notesMasterId xmlns:r="${OFFICE}" r:id="${link}"/></p:notesMasterIdLst>${next}`,
      ),
  )
  return path
}

/** The part with the notes of a slide, made when there is none. */
export function notesOf(deck, path) {
  const { office } = deck
  const known = relatedTo(office, path, 'notesSlides')
  if (known) return known
  const master = notesMaster(deck)
  const made = office.free('ppt/notesSlides/notesSlide', '.xml')
  office.parts.set(
    made,
    `${XML}<p:notes ${SPACES}><p:cSld>${tree(holder(2, 'Slide Image', 'sldImg', '') + holder(3, 'Notes', 'body', '', true))}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`,
  )
  declare(office, made, 'presentationml.notesSlide')
  office.relate(made, 'notesMaster', `/${master}`)
  office.relate(made, 'slide', `/${path}`)
  office.relate(path, 'notesSlide', `/${made}`)
  return made
}
