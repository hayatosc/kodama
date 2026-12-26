import * as v from 'valibot'

const StoredDrafts = v.record(v.string(), v.string())

function readDrafts(storageKey: string): Record<string, string> {
  try {
    const parsed = v.safeParse(StoredDrafts, JSON.parse(sessionStorage.getItem(storageKey) ?? '{}'))
    return parsed.success ? parsed.output : {}
  } catch {
    return {}
  }
}

function writeDrafts(storageKey: string, drafts: Readonly<Record<string, string>>): void {
  try {
    const kept = Object.entries(drafts).filter(([, text]) => text.trim() !== '')
    if (kept.length) sessionStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(kept)))
    else sessionStorage.removeItem(storageKey)
  } catch {}
}

export function createDrafts(storageKey = 'kodama.drafts') {
  let drafts: Record<string, string> = $state({})
  let loaded = false
  return {
    of: (agentId: string) => drafts[agentId] ?? '',
    set(agentId: string, text: string): void {
      drafts[agentId] = text
      if (loaded) writeDrafts(storageKey, drafts)
    },
    load(): void {
      drafts = { ...readDrafts(storageKey), ...drafts }
      loaded = true
      writeDrafts(storageKey, drafts)
    },
  }
}
