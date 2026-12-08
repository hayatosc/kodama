/** Configuration drafts owned by the dialog, not its transient detail panel. @module */
import { requestIds } from './admin.js'
import type { RollbackConfigRequest } from '@kodama/agents/protocol'

type Name = { displayName: string; slug: string }

function createDraft() {
  const name = $state<Name & { base?: Name; saving: boolean }>({
    displayName: '',
    slug: '',
    saving: false,
  })
  const draft = $state<{
    base: { version: number; json: string } | undefined
    json: string
    comment: string
    rollback: (RollbackConfigRequest & { agentId: string }) | undefined
    saving: boolean
    reloading: boolean
  }>({
    base: undefined,
    json: '',
    comment: '',
    rollback: undefined,
    saving: false,
    reloading: false,
  })
  return { draft, name, writes: requestIds() }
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
