import type { GrammarState, HighlighterCore, ThemedToken } from 'shiki/core'
import type { bundledLanguages } from 'shiki/langs'

type Grammars = typeof bundledLanguages

const THEME = 'kodama'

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

const CACHE_MAX_COST = 300_000
const CACHE_MAX_ENTRIES = 5_000
const CHARS_PER_COST = 64
const PREFIXES_PER_LANGUAGE = 4
// Shiki's default time limit leaves the rest of a line plain on a slow device.
const LIMITS = { tokenizeTimeLimit: 2_000, tokenizeMaxLineLength: 20_000 }

export type Highlighted = { tokens: ThemedToken[][] }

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
      ...LIMITS,
      grammarState,
      ...LIMITS,
    })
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
    ...LIMITS,
    grammarState,
    ...LIMITS,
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
      highlighter = undefined
      throw error
    })
  return highlighter
}

function isOffered(offered: Grammars, name: string): name is keyof Grammars {
  return Object.hasOwn(offered, name)
}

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

export function highlight(
  request: { code: string; language: string; incomplete: boolean },
  onready: (result: Highlighted) => void,
): void {
  const language = request.language.trim().toLowerCase()
  if (!language) return
  const key = `${language}\n${request.code}`
  const hit = cached(key)
  if (hit) {
    onready(hit)
    return
  }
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
}

export function styleOf(token: ThemedToken): string {
  const declarations: string[] = []
  if (token.color) declarations.push(`color: ${token.color}`)
  const fontStyle = token.fontStyle ?? 0
  if (fontStyle % 2 === 1) declarations.push('font-style: italic')
  if (Math.floor(fontStyle / 2) % 2 === 1) declarations.push('font-weight: 600')
  if (Math.floor(fontStyle / 4) % 2 === 1) declarations.push('text-decoration: underline')
  return declarations.join('; ')
}
