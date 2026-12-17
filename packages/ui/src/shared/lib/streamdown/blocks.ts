import { Lexer, type Token, type Tokens } from 'marked'

const LINK_DEFINITION = /^ {0,3}\[[^\]]+\]:/m
const HTML_OPEN_TAG = /<([A-Za-z][\w:-]*)[\s>/]/
const LINE_BREAKS = /\r\n|\r/g
const OPENING_FENCE = /^[ \t]{0,3}(`{3,}|~{3,})/
const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
const TABLE_DELIMITER_ROW = /^\|?[ \t]*:?-{1,}:?[ \t]*(\|[ \t]*:?-{1,}:?[ \t]*)*\|?$/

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

type Scan = { input: string; found: boolean }

type Split = {
  input: string
  blocks: readonly string[]
  verifiedCount: number
  verifiedLength: number
}

let linkScan: Scan | undefined
let lastSplit: Split | undefined

function grew(previous: Scan | undefined, input: string): previous is Scan {
  return (
    previous !== undefined &&
    input.length >= previous.input.length &&
    input.startsWith(previous.input)
  )
}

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

function countOpenTags(text: string, tag: string): number {
  const name = tag.toLowerCase()
  if (VOID_TAGS.has(name)) return 0
  const matches = text.match(pattern(openTagPatterns, name, `<${name}(?=[\\s>/])[^>]*>`))
  return matches?.filter((match) => !match.trimEnd().endsWith('/>')).length ?? 0
}

function countCloseTags(text: string, tag: string): number {
  const name = tag.toLowerCase()
  return text.match(pattern(closeTagPatterns, name, `</${name}(?=[\\s>])[^>]*>`))?.length ?? 0
}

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

function detach(text: string): string {
  return ` ${text}`.slice(1)
}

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

function settledCount(blocks: readonly string[]): number {
  for (let index = blocks.length - 3; index >= 0; index -= 1) {
    if (blocks[index]?.endsWith('\n\n')) return index + 1
  }
  return 0
}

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

export function parseMarkdownIntoBlocks(markdown: string): readonly string[] {
  if (markdown.includes('[^')) return [markdown]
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

function trailingFence(token: Token | undefined): string | undefined {
  if (token?.type === 'blockquote') return trailingFence(token.tokens?.at(-1))
  if (token?.type === 'list') {
    const items: Tokens.ListItem[] = token.items
    return trailingFence(items.at(-1)?.tokens.at(-1))
  }
  return token?.type === 'code' && token.codeBlockStyle !== 'indented' ? token.raw : undefined
}

export function hasIncompleteCodeFence(block: string): boolean {
  if (!block.includes('```') && !block.includes('~~~')) return false
  const raw = trailingFence(lex(block.replace(LINE_BREAKS, '\n')).tokens.at(-1))
  if (!raw) return false
  const [first, ...body] = raw.split('\n')
  const opening = OPENING_FENCE.exec(first ?? '')?.[1]
  if (!opening) return false
  return !body.some((line) => CLOSING_FENCE.exec(line)?.[1]?.startsWith(opening))
}

export function hasTable(block: string): boolean {
  return block.split('\n').some((line) => {
    const trimmed = line.trim()
    return trimmed.length > 0 && trimmed.includes('|') && TABLE_DELIMITER_ROW.test(trimmed)
  })
}
