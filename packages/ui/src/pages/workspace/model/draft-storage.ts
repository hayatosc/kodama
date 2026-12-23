import * as v from 'valibot'

const STORAGE_KEY = 'kodama.drafts'
const StoredDrafts = v.record(v.string(), v.string())

export function readDrafts(): Record<string, string> {
  try {
    const parsed = v.safeParse(
      StoredDrafts,
      JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '{}'),
    )
    return parsed.success ? parsed.output : {}
  } catch {
    return {}
  }
}

export function writeDrafts(drafts: Readonly<Record<string, string>>): void {
  try {
    const kept = Object.entries(drafts).filter(([, text]) => text.trim() !== '')
    if (kept.length) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(kept)))
    else sessionStorage.removeItem(STORAGE_KEY)
  } catch {}
}
