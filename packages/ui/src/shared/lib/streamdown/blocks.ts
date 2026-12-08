/**
 * Splits Markdown into blocks, so a streaming reply re-renders only the block still growing.
 * Ported from Streamdown 2.8.1 (`parseMarkdownIntoBlocks`, Apache-2.0, see `LICENSE` here): marked's
 * block lexer cuts the text, then blocks that only make sense together are joined again (an HTML
 * element spread over several tokens, a `$$` math block, the blank lines after a block). While
 * the text only grows, the blocks before the last blank line are kept and only the rest is lexed
 * again.
 *
 * @module
 */

import { Lexer, type Token } from 'marked'

const FOOTNOTE_DEFINITION = /\[\^[\w-]{1,200}\]:/
const FOOTNOTE_REFERENCE = /\[\^[\w-]{1,200}\][^:]/
const TRAILING_FOOTNOTE_REFERENCE = /\[\^[\w-]{1,200}\]$/
const LINK_DEFINITION = /^ {0,3}\[[^\]]+\]:/m
const HTML_OPEN_TAG = /<([A-Za-z][\w:-]*)[\s>/]/
const LINE_BREAKS = /\r\n|\r/g
const OPENING_FENCE = /^[ \t]{0,3}(`{3,}|~{3,})/
const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
const TABLE_DELIMITER_ROW = /^\|?[ \t]*:?-{1,}:?[ \t]*(\|[ \t]*:?-{1,}:?[ \t]*)*\|?$/

/** How much of a grown text is searched again: a footnote label is at most 200 characters. */
const RESCAN_CHARS = 205

/** Elements with no closing tag, which never hold the blocks after them. */
const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

/** A search over the last text, so a text that only grew is searched from near its old end. */
type Scan = { input: string; found: boolean }

/** The last split, with how many of its leading blocks were found again in the text after it. */
type Split = {
  input: string
  blocks: readonly string[]
  verifiedCount: number
  verifiedLength: number
}

let referenceScan: Scan | undefined
let definitionScan: Scan | undefined
let linkScan: Scan | undefined
let lastSplit: Split | undefined

function grew(previous: Scan | undefined, input: string): previous is Scan {
  return (
    previous !== undefined &&
    input.length >= previous.input.length &&
    input.startsWith(previous.input)
  )
}

function rescanned(previous: Scan, input: string): string {
  return input.slice(Math.max(0, previous.input.length - RESCAN_CHARS))
}

/** Whether the text cites a footnote (`[^1]`), counting one being typed at its end. */
function hasFootnoteReference(input: string): boolean {
  const previous = referenceScan
  const found = grew(previous, input)
    ? previous.found || FOOTNOTE_REFERENCE.test(rescanned(previous, input))
    : FOOTNOTE_REFERENCE.test(input)
  referenceScan = { input, found }
  return found || TRAILING_FOOTNOTE_REFERENCE.test(input.slice(-RESCAN_CHARS))
}

/** Whether the text defines a footnote (`[^1]: …`). */
function hasFootnoteDefinition(input: string): boolean {
  const previous = definitionScan
  const found = grew(previous, input)
    ? previous.found || FOOTNOTE_DEFINITION.test(rescanned(previous, input))
    : FOOTNOTE_DEFINITION.test(input)
  definitionScan = { input, found }
  return found
}

/** Whether the text defines a link reference (`[label]: url`), searched from the last `]`. */
function hasLinkDefinition(input: string): boolean {
  const previous = linkScan
  let found: boolean
  if (!grew(previous, input)) {
    found = LINK_DEFINITION.test(input)
  } else if (previous.found) {
    found = true
  } else {
    const length = previous.input.length
    const bracket = length >= 2 ? previous.input.lastIndexOf(']', length - 2) : -1
    const from = bracket < 0 ? 0 : input.lastIndexOf('\n', bracket) + 1
    found = LINK_DEFINITION.test(input.slice(from))
  }
  linkScan = { input, found }
  return found
}

const openTagPatterns = new Map<string, RegExp>()
const closeTagPatterns = new Map<string, RegExp>()

function pattern(cache: Map<string, RegExp>, tag: string, source: string): RegExp {
  const cached = cache.get(tag)
  if (cached) return cached
  const created = new RegExp(source, 'gi')
  cache.set(tag, created)
  return created
}

/** How many elements named `tag` open in `text`, leaving out void and self-closed ones. */
function countOpenTags(text: string, tag: string): number {
  const name = tag.toLowerCase()
  if (VOID_TAGS.has(name)) return 0
  const matches = text.match(pattern(openTagPatterns, name, `<${name}(?=[\\s>/])[^>]*>`))
  return matches?.filter((match) => !match.trimEnd().endsWith('/>')).length ?? 0
}

/** How many elements named `tag` close in `text`. */
function countCloseTags(text: string, tag: string): number {
  const name = tag.toLowerCase()
  return text.match(pattern(closeTagPatterns, name, `</${name}(?=[\\s>])[^>]*>`))?.length ?? 0
}

/** How many `$$` math delimiters the text holds. */
function countMathDelimiters(text: string): number {
  let count = 0
  for (let index = 0; index < text.length - 1; index += 1) {
    if (text[index] === '$' && text[index + 1] === '$') {
      count += 1
      index += 1
    }
  }
  return count
}

function lex(markdown: string): { tokens: Token[]; hasLinkDefinitions: boolean } {
  const lexer = new Lexer({ gfm: true })
  return {
    tokens: lexer.blockTokens(markdown),
    hasLinkDefinitions: Object.keys(lexer.tokens.links).length > 0,
  }
}

/**
 * A copy of a slice that does not keep the whole text it was cut from alive, as Streamdown does:
 * a slice of a long reply would otherwise hold every earlier version of it in memory.
 */
function detach(text: string): string {
  return ` ${text}`.slice(1)
}

/** Joins the tokens into blocks: open HTML elements and `$$` math keep what follows. */
function joinTokens(tokens: readonly Token[]): string[] {
  const blocks: string[] = []
  const openTags: string[] = []
  let afterCode = false
  for (const token of tokens) {
    const raw = token.raw
    const last = blocks.at(-1)
    if (last !== undefined && openTags.length > 0) {
      blocks[blocks.length - 1] = last + raw
      const tag = openTags.at(-1) ?? ''
      const opened = countOpenTags(raw, tag)
      const closed = countCloseTags(raw, tag)
      for (let index = 0; index < opened; index += 1) openTags.push(tag)
      for (let index = 0; index < closed; index += 1) {
        if (openTags.at(-1) === tag) openTags.pop()
      }
      continue
    }
    if (token.type === 'html' && 'block' in token && token.block === true) {
      const tag = HTML_OPEN_TAG.exec(raw)?.[1]
      if (tag && countOpenTags(raw, tag) > countCloseTags(raw, tag)) openTags.push(tag)
    }
    if (last !== undefined && token.type === 'space') {
      blocks[blocks.length - 1] = last + raw
      continue
    }
    if (last !== undefined && !afterCode && countMathDelimiters(last) % 2 === 1) {
      blocks[blocks.length - 1] = last + raw
      continue
    }
    blocks.push(raw)
    if (token.type !== 'space') afterCode = token.type === 'code'
  }
  return blocks
}

/** The blocks before the last blank line but one, which more text cannot change. */
function settledCount(blocks: readonly string[]): number {
  for (let index = blocks.length - 3; index >= 0; index -= 1) {
    if (blocks[index]?.endsWith('\n\n')) return index + 1
  }
  return 0
}

/** The split of a text that grew from the last one, or nothing when it must be split anew. */
function extend(previous: Split, input: string): Split | undefined {
  if (
    input.length <= previous.input.length ||
    !input.startsWith(previous.input) ||
    hasLinkDefinition(input)
  ) {
    return undefined
  }
  const settled = settledCount(previous.blocks)
  if (settled === 0) return undefined
  let count = previous.verifiedCount
  let length = previous.verifiedLength
  if (count > settled) {
    count = settled
    length = previous.blocks.slice(0, count).reduce((sum, block) => sum + block.length, 0)
  }
  while (count < settled) {
    const block = previous.blocks[count]
    if (block === undefined || !input.startsWith(block, length)) break
    length += block.length
    count += 1
  }
  if (count !== settled) return undefined
  const { tokens, hasLinkDefinitions } = lex(input.slice(length))
  if (hasLinkDefinitions) return undefined
  return {
    input,
    blocks: [...previous.blocks.slice(0, settled), ...joinTokens(tokens).map(detach)],
    verifiedCount: count,
    verifiedLength: length,
  }
}

/**
 * The Markdown cut into blocks that render on their own. A text with footnotes stays whole, since
 * a footnote and the text citing it must be rendered together, and so does one with link
 * definitions. The result of the last call is reused while the text only grows.
 */
export function parseMarkdownIntoBlocks(markdown: string): readonly string[] {
  const cites = hasFootnoteReference(markdown)
  const defines = hasFootnoteDefinition(markdown)
  if (cites || defines) return [markdown]
  const input = markdown.includes('\r') ? markdown.replace(LINE_BREAKS, '\n') : markdown
  if (lastSplit?.input === input) return lastSplit.blocks
  let split = lastSplit ? extend(lastSplit, input) : undefined
  if (!split) {
    const { tokens, hasLinkDefinitions } = lex(input)
    split = {
      input,
      blocks: hasLinkDefinitions ? [detach(input)] : joinTokens(tokens).map(detach),
      verifiedCount: 0,
      verifiedLength: 0,
    }
  }
  lastSplit = split
  return split.blocks
}

/** Whether the block ends inside a code fence that has not closed yet. */
export function hasIncompleteCodeFence(block: string): boolean {
  let marker: string | undefined
  let length = 0
  for (const line of block.split(/\r\n?|\n/)) {
    const fence = (marker === undefined ? OPENING_FENCE : CLOSING_FENCE).exec(line)?.[1]
    if (fence === undefined) continue
    if (marker === undefined) {
      marker = fence[0]
      length = fence.length
    } else if (fence[0] === marker && fence.length >= length) {
      marker = undefined
      length = 0
    }
  }
  return marker !== undefined
}

/** Whether the block holds a table, found by its delimiter row (`| --- | :-: |`). */
export function hasTable(block: string): boolean {
  return block.split('\n').some((line) => {
    const trimmed = line.trim()
    return trimmed.length > 0 && trimmed.includes('|') && TABLE_DELIMITER_ROW.test(trimmed)
  })
}
