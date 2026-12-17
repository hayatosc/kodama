export function formatDuration(durationMs: number): string {
  if (durationMs < 10_000) return `${(durationMs / 1000).toFixed(1)}s`
  return formatElapsed(durationMs)
}

export function formatElapsed(elapsedMs: number): string {
  const seconds = Math.floor(elapsedMs / 1000)
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`
}

export type JsonToken = {
  kind: 'key' | 'string' | 'literal' | 'punctuation'
  text: string
}

export function jsonTokens(value: unknown): JsonToken[] {
  const tokens: JsonToken[] = []
  print(value, tokens)
  return tokens
}

function print(value: unknown, tokens: JsonToken[]): void {
  if (Array.isArray(value)) {
    printList('[', ']', Array.from(value), tokens, (item) => print(item, tokens))
    return
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).filter(([, item]) => JSON.stringify(item) !== undefined)
    printList('{', '}', entries, tokens, ([key, item]) => {
      tokens.push({ kind: 'key', text: JSON.stringify(key) }, { kind: 'punctuation', text: ': ' })
      print(item, tokens)
    })
    return
  }
  const text = JSON.stringify(value) ?? 'null'
  tokens.push({ kind: typeof value === 'string' ? 'string' : 'literal', text })
}

function printList<T>(
  open: string,
  close: string,
  items: readonly T[],
  tokens: JsonToken[],
  printItem: (item: T) => void,
): void {
  if (items.length === 0) {
    tokens.push({ kind: 'punctuation', text: `${open}${close}` })
    return
  }
  const padding = open === '{' ? ' ' : ''
  tokens.push({ kind: 'punctuation', text: `${open}${padding}` })
  items.forEach((item, index) => {
    if (index > 0) tokens.push({ kind: 'punctuation', text: ', ' })
    printItem(item)
  })
  tokens.push({ kind: 'punctuation', text: `${padding}${close}` })
}
