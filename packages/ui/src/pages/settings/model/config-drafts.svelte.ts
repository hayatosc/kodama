import { requestIds } from './admin.js'
import type { AvatarChoice, RollbackConfigRequest } from '@kodama/agents/protocol'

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
  const avatar = $state<{ choice: AvatarChoice; saving: boolean }>({ choice: {}, saving: false })
  return { draft, name, avatar, writes: requestIds() }
}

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
