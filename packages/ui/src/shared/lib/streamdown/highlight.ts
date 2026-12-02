/**
 * Syntax highlighting for code blocks, ported from `@streamdown/code` 2.0.1 (Apache-2.0, see
 * `LICENSE` here): Shiki with its JavaScript regex engine, results cached by cost, and a growing
 * block tokenized from where its last complete line ended. Every bundled grammar is offered, by
 * name or alias, as in the plugin. Unlike the plugin, nothing of Shiki loads until a block first
 * needs it: the engine, the list of grammars, and each grammar come on first use. A reply's code is
 * drawn in the design's colors through Shiki's CSS variables theme rather than a GitHub theme, so
 * it follows light and dark like the rest of the screen. A language Shiki lacks stays plain.
 *
 * @module
 */

import type { GrammarState, HighlighterCore, ThemedToken } from 'shiki/core'
import type { bundledLanguages } from 'shiki/langs'

/** Shiki's grammars by name and alias, each a function that loads it as its own chunk. */
type Grammars = typeof bundledLanguages

const THEME = 'kodama'

/** The theme's colors: the same tokens ToolCall colors JSON with. */
const COLORS: Record<string, string> = {
  foreground: 'var(--foreground)',
  background: 'transparent',
  'token-keyword': 'var(--live)',
  'token-link': 'var(--live)',
  'token-string': 'var(--running)',
  'token-string-expression': 'var(--running)',
  'token-constant': 'var(--destructive)',
  'token-comment': 'var(--muted-foreground)',
  'token-punctuation': 'var(--muted-foreground)',
  'token-function': 'var(--foreground)',
  'token-parameter': 'var(--foreground)',
  'token-inserted': 'var(--live)',
  'token-deleted': 'var(--destructive)',
  'token-changed': 'var(--running)',
}

/** The cost budget of the result cache, about one token per 64 characters plus each token. */
const CACHE_MAX_COST = 300_000
const CACHE_MAX_ENTRIES = 5_000
const CHARS_PER_COST = 64
/** How many growing blocks per language keep the state their last complete line ended in. */
const PREFIXES_PER_LANGUAGE = 4

/** A highlighted block: its lines, each a list of colored tokens. */
export type Highlighted = { tokens: ThemedToken[][] }

/** What a growing block was tokenized up to: its complete lines and the grammar's state after. */
type Prefix = { prefix: string; rows: ThemedToken[][]; grammarState: GrammarState | undefined }

const results = new Map<string, { cost: number; result: Highlighted }>()
let resultsCost = 0
const prefixes = new Map<string, Prefix[]>()
let highlighter: Promise<HighlighterCore> | undefined
let grammars: Promise<Grammars> | undefined
const loading = new Map<string, Promise<void>>()

function costOf(code: string, result: Highlighted): number {
  let cost = result.tokens.length + Math.ceil(code.length / CHARS_PER_COST)
  for (const line of result.tokens) cost += line.length
  return cost
}

function cached(key: string): Highlighted | undefined {
  const entry = results.get(key)
  if (!entry) return undefined
  results.delete(key)
  results.set(key, entry)
  return entry.result
}

function forget(key: string): void {
  const entry = results.get(key)
  if (!entry) return
  results.delete(key)
  resultsCost -= entry.cost
}

function remember(key: string, code: string, result: Highlighted): void {
  forget(key)
  const cost = costOf(code, result)
  results.set(key, { cost, result })
  resultsCost += cost
  while ((resultsCost > CACHE_MAX_COST || results.size > CACHE_MAX_ENTRIES) && results.size > 1) {
    const oldest = results.keys().next().value
    if (oldest === undefined) break
    forget(oldest)
  }
}

function takePrefix(language: string, code: string): Prefix | undefined {
  const list = prefixes.get(language)
  const index = list?.findIndex((entry) => code.startsWith(entry.prefix)) ?? -1
  return index === -1 ? undefined : list?.splice(index, 1)[0]
}

function keepPrefix(language: string, entry: Prefix): void {
  const list = prefixes.get(language) ?? []
  list.unshift(entry)
  if (list.length > PREFIXES_PER_LANGUAGE) list.pop()
  prefixes.set(language, list)
}

function shift(rows: ThemedToken[][], offset: number): void {
  if (offset === 0) return
  for (const row of rows) for (const token of row) token.offset += offset
}

/** Tokenizes `code`, continuing from the complete lines of a block it grew from. */
function tokenize(shiki: HighlighterCore, code: string, language: string): Highlighted {
  const previous = takePrefix(language, code)
  let prefix = previous?.prefix ?? ''
  let rows = previous?.rows ?? []
  let grammarState = previous?.grammarState
  const lastLine = code.lastIndexOf('\n') + 1
  if (lastLine > prefix.length) {
    const lines = shiki.codeToTokens(code.slice(prefix.length, lastLine), {
      lang: language,
      theme: THEME,
      grammarState,
    })
    // The slice ends with a line break, so its last row is empty.
    lines.tokens.pop()
    shift(lines.tokens, prefix.length)
    rows = rows.concat(lines.tokens)
    grammarState = lines.grammarState
    prefix = code.slice(0, lastLine)
    keepPrefix(language, { prefix, rows, grammarState })
  } else if (previous) {
    keepPrefix(language, previous)
  }
  const tail = shiki.codeToTokens(code.slice(lastLine), {
    lang: language,
    theme: THEME,
    grammarState,
  })
  shift(tail.tokens, lastLine)
  return { tokens: rows.concat(tail.tokens) }
}

function load(): Promise<HighlighterCore> {
  highlighter ??= Promise.all([import('shiki/core'), import('shiki/engine/javascript')])
    .then(([{ createCssVariablesTheme, createHighlighterCore }, { createJavaScriptRegexEngine }]) =>
      createHighlighterCore({
        themes: [createCssVariablesTheme({ name: THEME, variableDefaults: COLORS })],
        langs: [],
        engine: createJavaScriptRegexEngine({ forgiving: true }),
      }),
    )
    .catch((error: unknown) => {
      // A chunk that failed to load is tried again by the next block.
      highlighter = undefined
      throw error
    })
  return highlighter
}

function isOffered(offered: Grammars, name: string): name is keyof Grammars {
  return Object.hasOwn(offered, name)
}

/** Shiki with the named grammar loaded, or nothing when Shiki has no grammar by that name. */
async function withGrammar(name: string): Promise<HighlighterCore | undefined> {
  grammars ??= import('shiki/langs')
    .then((module) => module.bundledLanguages)
    .catch((error: unknown) => {
      grammars = undefined
      throw error
    })
  const [shiki, offered] = await Promise.all([load(), grammars])
  if (!isOffered(offered, name)) return undefined
  let pending = loading.get(name)
  if (!pending) {
    pending = offered[name]()
      .then((module) => shiki.loadLanguage(...module.default))
      .catch((error: unknown) => {
        loading.delete(name)
        throw error
      })
    loading.set(name, pending)
  }
  await pending
  return shiki
}

/**
 * Highlights a code block. A block highlighted before comes back at once; otherwise this returns
 * nothing and calls `onready` once Shiki and the grammar have loaded, or never when Shiki has no
 * grammar for the language. A block still being written is not cached, since the next call has
 * more of it.
 */
export function highlight(
  request: { code: string; language: string; incomplete: boolean },
  onready: (result: Highlighted) => void,
): Highlighted | undefined {
  const language = request.language.trim().toLowerCase()
  if (!language) return undefined
  const key = `${language}\n${request.code}`
  const hit = cached(key)
  if (hit) return hit
  withGrammar(language)
    .then((shiki) => {
      if (!shiki) return
      let result = cached(key)
      if (!result) {
        result = tokenize(shiki, request.code, language)
        if (!request.incomplete) remember(key, request.code, result)
      }
      onready(result)
    })
    .catch((error: unknown) => {
      console.error('Failed to highlight code:', error)
    })
  return undefined
}

/** A token's inline style: its color and Shiki's font style bits (italic, bold, underline). */
export function styleOf(token: ThemedToken): string {
  const declarations: string[] = []
  if (token.color) declarations.push(`color: ${token.color}`)
  const fontStyle = token.fontStyle ?? 0
  if (fontStyle % 2 === 1) declarations.push('font-style: italic')
  if (Math.floor(fontStyle / 2) % 2 === 1) declarations.push('font-weight: 600')
  if (Math.floor(fontStyle / 4) % 2 === 1) declarations.push('text-decoration: underline')
  return declarations.join('; ')
}
