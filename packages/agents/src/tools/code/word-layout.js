import { attribute, CONTENT, escapeXml, OFFICE } from 'office-package'
import { child, DOCUMENT, element, find, parse, textOf, WORD } from 'office-tree'

const MAIN = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const DEEPEST = 3
const INDENT = 210

const run = (...children) => element('w:r', '', children)
const mark = (type, more = '') => run(element('w:fldChar', ` w:fldCharType="${type}"${more}`))
const text = (value) => element('w:t', ' xml:space="preserve"', [escapeXml(value)])
const styled = (id) => element('w:pStyle', ` w:val="${escapeXml(id)}"`)

function styleNamed(office, name) {
  const styles = parse(office.text('word/styles.xml') ?? '')
  const found = [...find(styles, 'w:style')].find(
    ({ node }) =>
      attribute(child(node, 'w:name')?.attributes ?? '', 'w:val')?.toLowerCase() === name,
  )
  return found && attribute(found.node.attributes, 'w:styleId')
}

function bookmarkOf(paragraph, number) {
  const known = [...find(paragraph, 'w:bookmarkStart')]
    .map(({ node }) => attribute(node.attributes, 'w:name'))
    .find((name) => name?.startsWith('_Toc'))
  if (known) return known
  const name = `_Toc9${String(number).padStart(8, '0')}`
  const first = paragraph.children.findIndex((one) => one.name === 'w:pPr') + 1
  paragraph.children.splice(
    first,
    0,
    element('w:bookmarkStart', ` w:id="${number}" w:name="${name}"`),
  )
  paragraph.children.push(element('w:bookmarkEnd', ` w:id="${number}"`))
  return name
}

/** A table of contents that Word completes with page numbers, which only Word knows. */
export function tableOfContents(office, root, headings, title) {
  const listed = headings.filter(({ level }) => level <= DEEPEST)
  if (listed.length === 0)
    throw new Error('No paragraph is set as a heading in this file, so there is nothing to list')
  if ([...find(root, 'w:instrText')].some(({ node }) => /^\s*TOC\b/.test(node.children.join(''))))
    throw new Error('The file has a table of contents already. Word updates it by itself')
  let number = Math.max(
    0,
    ...Array.from(find(root, 'w:bookmarkStart'), ({ node }) =>
      Number(attribute(node.attributes, 'w:id')),
    ),
  )
  const entries = listed.map(({ node, level, label }) => {
    const style = styleNamed(office, `toc ${level}`)
    const look = style ? styled(style) : element('w:ind', ` w:left="${INDENT * (level - 1)}"`)
    const link = element('w:hyperlink', ` w:anchor="${bookmarkOf(node, ++number)}" w:history="1"`, [
      run(text(`${label && `${label} `}${textOf(node, WORD)}`)),
    ])
    return element('w:p', '', [element('w:pPr', '', [look]), link])
  })
  entries[0].children.splice(
    1,
    0,
    mark('begin', ' w:dirty="true"'),
    run(element('w:instrText', ' xml:space="preserve"', [` TOC \\o "1-${DEEPEST}" \\h \\z \\u `])),
    mark('separate'),
  )
  entries.at(-1).children.push(mark('end'))
  const headingStyle = styleNamed(office, 'toc heading')
  const heading = element('w:p', '', [
    element('w:pPr', '', headingStyle ? [styled(headingStyle)] : [element('w:keepNext')]),
    run(
      ...(headingStyle
        ? []
        : [element('w:rPr', '', [element('w:b'), element('w:sz', ' w:val="28"')])]),
      text(title),
    ),
  ])
  return [heading, ...entries, element('w:p')]
}

const TAGS = { header: 'w:hdr', footer: 'w:ftr' }

/** The headers or footers of ordinary pages; the first section gets one when it has none. */
function marginsOf(office, names, roots, kind) {
  const document = roots[names.indexOf(DOCUMENT)]
  const body = child(child(document, 'w:document'), 'w:body')
  let sections = [...find(body, 'w:sectPr')].map(({ node }) => node)
  if (sections.length === 0) {
    sections = [element('w:sectPr')]
    body.children.push(sections[0])
  }
  const referenceOf = (section) =>
    section.children.find(
      ({ name, attributes }) =>
        name === `w:${kind}Reference` && attribute(attributes, 'w:type') === 'default',
    )
  if (!referenceOf(sections[0])) {
    const path = office.free(`word/${kind}`, '.xml')
    office.parts.set(path, '')
    names.push(path)
    roots.push(element('', '', [element(TAGS[kind], ` xmlns:w="${MAIN}" xmlns:r="${OFFICE}"`)]))
    office.declare(
      `<Override PartName="/${path}" ContentType="${CONTENT}.wordprocessingml.${kind}+xml"/>`,
    )
    const link = office.relate(DOCUMENT, kind, `/${path}`)
    sections[0].children.unshift(
      element(`w:${kind}Reference`, ` xmlns:r="${OFFICE}" w:type="default" r:id="${link}"`),
    )
  }
  const targets = office.targets(DOCUMENT)
  const paths = sections
    .map(referenceOf)
    .filter(Boolean)
    .map(({ attributes }) => targets.get(attribute(attributes, 'r:id')))
  return [...new Set(paths)].map((path) => child(roots[names.indexOf(path)], TAGS[kind]))
}

function addToMargins(office, names, roots, kind, align, content) {
  for (const margin of marginsOf(office, names, roots, kind)) {
    const drawn = ['w:drawing', 'w:pict', 'w:fldSimple', 'w:instrText']
    const isBlank = (node) =>
      node.name === 'w:p' &&
      textOf(node, WORD).trim() === '' &&
      drawn.every((name) => find(node, name).next().done)
    const last = margin.children.at(-1)
    if (last && typeof last !== 'string' && isBlank(last)) margin.children.pop()
    margin.children.push(
      element('w:p', '', [element('w:pPr', '', [element('w:jc', ` w:val="${align}"`)]), content()]),
    )
  }
}

export const addMarginText = (office, names, roots, kind, value) =>
  addToMargins(office, names, roots, kind, kind === 'header' ? 'right' : 'center', () =>
    run(text(value)),
  )

export function addPageNumbers(office, names, roots) {
  const numbered = names.some(
    (name, i) =>
      /\/(?:header|footer)\d*\.xml$/.test(name) &&
      [
        ...Array.from(find(roots[i], 'w:instrText'), ({ node }) => node.children.join('')),
        ...Array.from(find(roots[i], 'w:fldSimple'), ({ node }) =>
          attribute(node.attributes, 'w:instr'),
        ),
      ].some((field) => /^\s*PAGE\b/.test(field)),
  )
  if (numbered) throw new Error('The pages of this file are numbered already')
  addToMargins(office, names, roots, 'footer', 'center', () =>
    element('w:fldSimple', ' w:instr=" PAGE "', [run(text('1'))]),
  )
}
