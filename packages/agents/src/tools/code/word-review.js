import { attribute, CONTENT, escapeXml, XML } from 'office-package'
import {
  child,
  copy,
  DOCUMENT,
  element,
  find,
  paragraphsOf,
  parse,
  setText,
  textOf,
  WORD,
  write,
} from 'office-tree'

const AUTHOR = 'Kodama'
const COMMENTS = 'word/comments.xml'
const MAIN = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const MARKS = ['w:ins', 'w:del', 'w:moveFrom', 'w:moveTo']
const HISTORY = [...MARKS, 'w:rPrChange', 'w:pPrChange', 'w:trPrChange', 'w:tcPrChange']

/** The settings of a node without the record of who changed them. */
export function withoutHistory(node) {
  node.children = node.children
    .filter(({ name }) => !HISTORY.includes(name))
    .map((one) => (typeof one === 'string' ? one : withoutHistory(one)))
  return node
}

const runsOf = (paragraph) => {
  let end = 0
  return [...find(paragraph, 'w:r', ['w:p', 'w:del'])].map(({ node, parents }) => {
    const start = end
    end += textOf(node, WORD).length
    return { node, parents, start, end }
  })
}

const replaceNode = (parents, node, ...others) => {
  const { children } = parents.at(-1)
  children.splice(children.indexOf(node), 1, ...others)
}

/** Makes a run end at this place of the text. */
function splitAt(paragraph, offset) {
  const run = runsOf(paragraph).find(({ start, end }) => start < offset && offset < end)
  if (!run) return
  const look = child(run.node, 'w:rPr')
  const [before, after] = [[], []]
  let at = run.start
  for (const one of run.node.children) {
    if (one === look) continue
    const text = textOf(element('', '', [one]), WORD)
    const end = at + text.length
    if (one.name === 'w:t' && at < offset && offset < end)
      for (const [side, part] of [
        [before, text.slice(0, offset - at)],
        [after, text.slice(offset - at)],
      ]) {
        const piece = element('w:t')
        setText(piece, part, WORD)
        side.push(piece)
      }
    else (end <= offset && at < offset ? before : after).push(one)
    at = end
  }
  const half = (children) =>
    element('w:r', run.node.attributes, [...(look ? [copy(look)] : []), ...children])
  replaceNode(run.parents, run.node, half(before), half(after))
}

/** The runs of a part of the text of a paragraph, which are split to begin and end there. */
function runsBetween(paragraph, start, end) {
  splitAt(paragraph, start)
  splitAt(paragraph, end)
  return runsOf(paragraph).filter((run) => run.start < end && run.end > start)
}

/** Puts nodes before or after a run, and outside of the insertion that the run is a part of. */
function insertBeside({ node, parents }, before, added, newId) {
  const holder = parents.at(-1)
  const index = holder.children.indexOf(node) + (before ? 0 : 1)
  if (holder.name !== 'w:ins') {
    holder.children.splice(index, 0, added)
    return
  }
  const rest = holder.children.splice(index)
  const attributes = holder.attributes.replace(/(\sw:id=")[^"]*/, (_, name) => name + newId())
  replaceNode(
    parents.slice(0, -1),
    holder,
    ...(holder.children.length > 0 ? [holder] : []),
    added,
    ...(rest.length > 0
      ? [index === 0 ? { ...holder, children: rest } : element('w:ins', attributes, rest)]
      : []),
  )
}

const deleted = (node) => {
  if (typeof node === 'string') return node
  const name = { 'w:t': 'w:delText', 'w:instrText': 'w:delInstrText' }[node.name] ?? node.name
  return { ...node, name, children: node.children.map(deleted) }
}

const highestId = (roots, names) =>
  Math.max(
    0,
    ...roots.flatMap((root) =>
      names.flatMap((name) =>
        [...find(root, name)].map(({ node }) => Number(attribute(node.attributes, 'w:id') ?? 0)),
      ),
    ),
  )

const now = () => `${new Date().toISOString().slice(0, 19)}Z`

/** Records changes as Word does with Track Changes, so that a person can accept or reject them. */
export function tracker(roots) {
  let id = highestId(roots, HISTORY)
  const stamp = () => ` w:id="${++id}" w:author="${AUTHOR}" w:date="${now()}"`
  const mark = (name, ...children) => element(name, stamp(), children)
  const remove = ({ node, parents }) => {
    if (!parents.some(({ name }) => name === 'w:del'))
      replaceNode(parents, node, mark('w:del', deleted(node)))
  }
  const markEnd = (paragraph, name) => {
    let settings = child(paragraph, 'w:pPr')
    if (!settings) paragraph.children.unshift((settings = element('w:pPr')))
    let look = child(settings, 'w:rPr')
    if (!look) {
      look = element('w:rPr')
      const next = settings.children.findIndex((one) =>
        ['w:sectPr', 'w:pPrChange'].includes(one.name),
      )
      settings.children.splice(next < 0 ? settings.children.length : next, 0, look)
    }
    if (!child(look, name)) look.children.unshift(mark(name))
  }
  const markRow = (row, name) => {
    let settings = child(row, 'w:trPr')
    if (!settings) {
      settings = element('w:trPr')
      row.children.splice(child(row, 'w:tblPrEx') ? 1 : 0, 0, settings)
    }
    const next = settings.children.findIndex((one) => one.name === 'w:trPrChange')
    settings.children.splice(next < 0 ? settings.children.length : next, 0, mark(name))
  }
  const each = (node, onRow, onParagraph) => {
    const box = element('', '', [node])
    const rows = [...find(box, 'w:tr')]
    for (const { node: row } of rows) onRow(row)
    for (const { node: paragraph } of paragraphsOf(box, WORD)) onParagraph(paragraph)
  }
  return {
    replace(paragraph, start, length, text) {
      const old = runsBetween(paragraph, start, start + length)
      const near =
        old.at(-1) ??
        runsOf(paragraph).findLast((run) => run.end === start && run.start < run.end) ??
        runsOf(paragraph).find((run) => run.start === start)
      if (text && near) {
        const look = child((old[0] ?? near).node, 'w:rPr')
        const content = element('w:t')
        setText(content, text, WORD)
        const added = mark(
          'w:ins',
          element('w:r', '', [...(look ? [withoutHistory(copy(look))] : []), content]),
        )
        const before = old.length === 0 && near.start === start
        insertBeside(near, before, added, () => ++id)
      }
      for (const run of runsBetween(paragraph, start, start + length))
        if (old.some(({ node }) => node === run.node)) remove(run)
    },
    added(node) {
      each(
        node,
        (row) => markRow(row, 'w:ins'),
        (paragraph) => {
          markEnd(paragraph, 'w:ins')
          for (const { node: run, parents } of runsOf(paragraph))
            replaceNode(parents, run, mark('w:ins', run))
        },
      )
    },
    removed(node) {
      each(
        node,
        (row) => markRow(row, 'w:del'),
        (paragraph) => {
          markEnd(paragraph, 'w:del')
          for (const run of runsOf(paragraph)) remove(run)
        },
      )
    },
    formatted(run, before) {
      const look = child(run, 'w:rPr')
      if (!child(look, 'w:rPrChange'))
        look.children.push(mark('w:rPrChange', before ?? element('w:rPr')))
    },
  }
}

/** Keeps every tracked change of a file as if it had always been so. */
export function acceptChanges(roots) {
  let count = 0
  const visit = (node) => {
    node.children = node.children.flatMap((one) => {
      if (typeof one === 'string') return [one]
      if (HISTORY.includes(one.name)) count++
      if (['w:ins', 'w:moveTo'].includes(one.name)) {
        visit(one)
        return one.children
      }
      if (HISTORY.includes(one.name) || /^w:move(?:From|To)Range/.test(one.name)) return []
      const settings = child(one, 'w:trPr') ?? child(child(one, 'w:pPr'), 'w:rPr')
      const gone = child(settings, 'w:del') ?? child(settings, 'w:moveFrom')
      visit(one)
      const empty = one.name === 'w:tr' || (one.name === 'w:p' && ![...find(one, 'w:r')].length)
      const needed = node.name === 'w:tc' && one === node.children.at(-1)
      return gone && empty && !needed ? [] : [one]
    })
  }
  for (const root of roots) visit(root)
  if (count === 0) throw new Error('This file has no tracked changes')
}

const ANCHORS = ['w:commentRangeStart', 'w:commentRangeEnd', 'w:commentReference']

/** Puts a comment beside a text of the file. */
export function addComment(office, roots, paragraph, { comment, on }) {
  const ids = [...roots, parse(office.text(COMMENTS) ?? '')]
  const id = highestId(ids, ['w:comment', 'w:commentRangeStart']) + 1
  const start = textOf(paragraph, WORD).indexOf(on)
  const runs = () => runsBetween(paragraph, start, start + on.length)
  const anchor = (name) => element(name, ` w:id="${id}"`)
  let history = highestId(roots, HISTORY)
  const newId = () => ++history
  insertBeside(runs()[0], true, anchor('w:commentRangeStart'), newId)
  insertBeside(runs().at(-1), false, element('w:r', '', [anchor('w:commentReference')]), newId)
  insertBeside(runs().at(-1), false, anchor('w:commentRangeEnd'), newId)
  if (!office.parts.has(COMMENTS)) {
    office.parts.set(COMMENTS, `${XML}<w:comments xmlns:w="${MAIN}"></w:comments>`)
    office.declare(
      `<Override PartName="/${COMMENTS}" ContentType="${CONTENT}.wordprocessingml.comments+xml"/>`,
    )
    office.relate(DOCUMENT, 'comments', `/${COMMENTS}`)
  }
  const lines = comment
    .split('\n')
    .map((line) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`)
  const made = `<w:comment w:id="${id}" w:author="${AUTHOR}" w:date="${now()}" w:initials="K">${lines.join('')}</w:comment>`
  const part = parse(office.text(COMMENTS))
  child(part, 'w:comments').children.push(...parse(made).children)
  office.parts.set(COMMENTS, write(part))
}

/** Removes one comment by its text, or all of them. */
export function deleteComments(office, roots, which) {
  const part = parse(office.text(COMMENTS) ?? '')
  const list = child(part, 'w:comments')
  const textOfComment = (node) =>
    paragraphsOf(node, WORD)
      .map((one) => textOf(one.node, WORD))
      .join('\n')
  const gone = (list?.children ?? []).filter(
    (node) => node.name === 'w:comment' && (which === true || textOfComment(node).includes(which)),
  )
  if (gone.length === 0)
    throw new Error(which === true ? 'This file has no comments' : 'No comment has this text')
  list.children = list.children.filter((node) => !gone.includes(node))
  office.parts.set(COMMENTS, write(part))
  const ids = gone.map(({ attributes }) => attribute(attributes, 'w:id'))
  const anchors = roots.flatMap((root) => ANCHORS.flatMap((name) => [...find(root, name)]))
  for (const { node, parents } of anchors)
    if (ids.includes(attribute(node.attributes, 'w:id'))) replaceNode(parents, node)
  const paragraphs = gone.flatMap((node) =>
    paragraphsOf(node, WORD).map((one) => attribute(one.node.attributes, 'w14:paraId')),
  )
  for (const name of ['word/commentsExtended.xml', 'word/commentsIds.xml']) {
    if (!office.parts.has(name)) continue
    const extra = parse(office.text(name))
    for (const root of extra.children)
      if (typeof root !== 'string')
        root.children = root.children.filter(
          (one) =>
            typeof one === 'string' ||
            !paragraphs.includes(/\w+:paraId="([^"]*)"/.exec(one.attributes)?.[1]),
        )
    office.parts.set(name, write(extra))
  }
  return gone.map(textOfComment)
}
