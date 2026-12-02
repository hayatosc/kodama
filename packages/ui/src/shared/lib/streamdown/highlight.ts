/**
 * Syntax highlighting for code blocks, ported from `@streamdown/code` 2.0.1 (Apache-2.0, see
 * `LICENSE` here): Shiki with its JavaScript regex engine, results cached by cost, and a growing
 * block tokenized from where its last complete line ended. Unlike the plugin, Shiki and each
 * grammar load only when a block first needs them, and a reply's code is drawn in the design's
 * colors through Shiki's CSS variables theme rather than a GitHub theme, so it follows light and
 * dark like the rest of the screen. The grammars are the ones a reply mostly holds; any other
 * language stays plain.
 *
 * @module
 */

import type { GrammarState, HighlighterCore, LanguageRegistration, ThemedToken } from 'shiki/core'

type Grammar = () => Promise<{ default: LanguageRegistration[] }>

/** The grammars offered, by Shiki's name; each loads as its own chunk. */
const GRAMMARS: Record<string, Grammar> = {
  css: () => import('shiki/langs/css.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  dockerfile: () => import('shiki/langs/dockerfile.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  jsonc: () => import('shiki/langs/jsonc.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  shellscript: () => import('shiki/langs/shellscript.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  svelte: () => import('shiki/langs/svelte.mjs'),
  toml: () => import('shiki/langs/toml.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  typescript: () => import('shiki/langs/typescript.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
}

/** Other names a fence may give those grammars, from Shiki's language list. */
const ALIASES: Record<string, string> = {
  bash: 'shellscript',
  cjs: 'javascript',
  cts: 'typescript',
  docker: 'dockerfile',
  js: 'javascript',
  md: 'markdown',
  mjs: 'javascript',
  mts: 'typescript',
  py: 'python',
  rs: 'rust',
  sh: 'shellscript',
  shell: 'shellscript',
  ts: 'typescript',
  yml: 'yaml',
  zsh: 'shellscript',
}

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
const loading = new Map<string, Promise<void>>()

/** Shiki's name for the fence's language, or nothing when it is not offered. */
export function grammarOf(language: string): string | undefined {
  const name = language.trim().toLowerCase()
  const resolved = ALIASES[name] ?? name
  return resolved in GRAMMARS ? resolved : undefined
}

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
  highlighter ??= Promise.all([import('shiki/core'), import('shiki/engine/javascript')]).then(
    ([{ createCssVariablesTheme, createHighlighterCore }, { createJavaScriptRegexEngine }]) =>
      createHighlighterCore({
        themes: [createCssVariablesTheme({ name: THEME, variableDefaults: COLORS })],
        langs: [],
        engine: createJavaScriptRegexEngine({ forgiving: true }),
      }),
  )
  return highlighter
}

async function withGrammar(language: string): Promise<HighlighterCore> {
  const shiki = await load()
  const grammar = GRAMMARS[language]
  if (grammar && !shiki.getLoadedLanguages().includes(language)) {
    let pending = loading.get(language)
    if (!pending) {
      pending = grammar().then((module) => shiki.loadLanguage(...module.default))
      loading.set(language, pending)
    }
    await pending
  }
  return shiki
}

/**
 * Highlights a code block. A block highlighted before comes back at once; otherwise this returns
 * nothing and calls `onready` once Shiki and the grammar have loaded. A block still being written
 * is not cached, since the next call has more of it.
 */
export function highlight(
  request: { code: string; language: string; incomplete: boolean },
  onready: (result: Highlighted) => void,
): Highlighted | undefined {
  const language = grammarOf(request.language)
  if (language === undefined) return undefined
  const key = `${language}\n${request.code}`
  const hit = cached(key)
  if (hit) return hit
  withGrammar(language)
    .then((shiki) => {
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
