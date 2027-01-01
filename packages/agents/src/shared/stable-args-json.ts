function normalizeForJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeForJson)
  if (value !== null && typeof value === 'object') {
    const entries: [string, unknown][] = []
    for (const key of Object.keys(value).sort()) {
      const entry = Object.getOwnPropertyDescriptor(value, key)?.value
      if (entry !== undefined) entries.push([key, normalizeForJson(entry)])
    }
    return Object.fromEntries(entries)
  }
  return value
}

export function stableArgsJson(args: unknown): string {
  return JSON.stringify(normalizeForJson(args)) ?? 'null'
}
