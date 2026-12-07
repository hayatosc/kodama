/** Configuration drafts owned by the dialog, not its transient detail panel. @module */
import { requestIds } from './admin.js'

function createDraft() {
  const draft = $state<{
    base: { version: number; json: string } | undefined
    json: string
    comment: string
    saving: boolean
    reloading: boolean
  }>({
    base: undefined,
    json: '',
    comment: '',
    saving: false,
    reloading: false,
  })
  return { draft, writes: requestIds() }
}

/** Keep each draft, its base version and any in-flight save tied to its agent. */
export function createConfigDrafts() {
  const drafts = new Map<string, ReturnType<typeof createDraft>>()
  return (agentId: string) => {
    const existing = drafts.get(agentId)
    if (existing) return existing
    const created = createDraft()
    drafts.set(agentId, created)
    return created
  }
}
