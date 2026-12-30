import { attribute, elements, relations, tokens } from './xml.js'

function partsOf(files, part, type) {
  return [...relations(files, part).values()]
    .filter((one) => one.type.endsWith(`/${type}`))
    .map(({ target }) => files.read(target))
}

const names = (xmls, element, name) =>
  new Map(
    xmls
      .flatMap((xml) => elements(xml, element))
      .map((attributes) => [attribute(attributes, 'id'), attribute(attributes, name) ?? '']),
  )

/** Every element of these names with the text directly for it, not that of its replies. */
function said(xml, wanted, textNames) {
  const found = []
  const open = []
  let reading = false
  for (const token of tokens(xml)) {
    if (token.text !== undefined) {
      if (reading && open.length > 0) open.at(-1).text += token.text
    } else if (textNames.includes(token.name)) reading = token.open && !token.close
    else if (token.name === 'p' && token.close && open.length > 0) open.at(-1).text += ' '
    else if (wanted.includes(token.name)) {
      if (token.open) {
        const one = { attributes: token.attributes, text: '', parent: open.at(-1) }
        found.push(one)
        open.push(one)
      }
      if (token.close) open.pop()
    }
  }
  return found
}

function authorsOf(xml) {
  const authors = []
  let reading = false
  for (const token of tokens(xml)) {
    if (token.name === 'commentList') break
    if (token.name === 'author') {
      if (token.open) authors.push('')
      reading = !token.close
    } else if (reading && token.text !== undefined) authors[authors.length - 1] += token.text
  }
  return authors
}

const isDone = (attributes) => ['1', 'true'].includes(attribute(attributes, 'done'))

/** The comments of a sheet. Threads also leave a plain copy for old versions of Excel, which is left out. */
export function sheetComments(files, sheet) {
  const people = names(partsOf(files, 'xl/workbook.xml', 'person'), 'person', 'displayName')
  const threads = partsOf(files, sheet, 'threadedComment').flatMap((xml) =>
    said(xml, ['threadedComment'], ['text']),
  )
  const resolved = new Set(
    threads.filter((one) => isDone(one.attributes)).map((one) => attribute(one.attributes, 'id')),
  )
  const threaded = threads.map(({ attributes, text }) => ({
    author: people.get(attribute(attributes, 'personId')) ?? '',
    on: attribute(attributes, 'ref'),
    text,
    resolved: resolved.has(attribute(attributes, 'parentId') ?? attribute(attributes, 'id')),
  }))
  const plain = partsOf(files, sheet, 'comments').flatMap((xml) => {
    const authors = authorsOf(xml)
    return said(xml, ['comment'], ['t']).map(({ attributes, text }) => ({
      author: authors[Number(attribute(attributes, 'authorId'))] ?? '',
      on: attribute(attributes, 'ref'),
      text,
      resolved: false,
    }))
  })
  return [
    ...threaded,
    ...plain
      .filter(({ author }) => !author.startsWith('tc='))
      .map((one) => ({
        ...one,
        text: one.text.startsWith(`${one.author}:`)
          ? one.text.slice(one.author.length + 1)
          : one.text,
      })),
  ]
}

export function slideComments(files, slide) {
  const deck = 'ppt/presentation.xml'
  const people = new Map([
    ...names(partsOf(files, deck, 'commentAuthors'), 'cmAuthor', 'name'),
    ...names(partsOf(files, deck, 'authors'), 'author', 'name'),
  ])
  return partsOf(files, slide, 'comments').flatMap((xml) =>
    said(xml, ['cm', 'reply'], ['t', 'text']).map(({ attributes, text, parent }) => ({
      author: people.get(attribute(attributes, 'authorId')) ?? '',
      text,
      resolved: attribute((parent ?? { attributes }).attributes, 'status') === 'resolved',
    })),
  )
}

export function* commentLines(comments) {
  if (comments.length > 0) yield '[Comments]\n'
  for (const { author, on, text, resolved } of comments)
    yield `${author}${on ? ` on "${on}"` : ''}${resolved ? ' (resolved)' : ''}: ${text.replaceAll(/\s+/g, ' ').trim()}\n`
}
