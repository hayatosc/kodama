import * as v from 'valibot'

const STORAGE_KEY = 'kodama.drafts'
const StoredDrafts = v.record(v.string(), v.string())

function readDrafts(): Record<string, string> {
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

function writeDrafts(drafts: Readonly<Record<string, string>>): void {
  try {
    const kept = Object.entries(drafts).filter(([, text]) => text.trim() !== '')
    if (kept.length) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(kept)))
    else sessionStorage.removeItem(STORAGE_KEY)
  } catch {}
}

export function createDrafts() {
  let drafts: Record<string, string> = $state({})
  let loaded = false
  return {
    of: (agentId: string) => drafts[agentId] ?? '',
    set(agentId: string, text: string): void {
      drafts[agentId] = text
      if (loaded) writeDrafts(drafts)
    },
    load(): void {
      drafts = { ...readDrafts(), ...drafts }
      loaded = true
      writeDrafts(drafts)
    },
  }
}
