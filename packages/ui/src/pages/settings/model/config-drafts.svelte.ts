import { requestIds } from '#shared/api/request-ids.js'
import type { Kept } from '#shared/lib/reconciled.svelte.js'
import type { AgentSummary, AvatarChoice, RollbackConfigRequest } from '@kodama/agents/protocol'

export type NameEdit = { base: string; value: string }
export type ConfigEdit = {
  base: { version: number; json: string }
  json: string
  comment: string
}

export function reconcileName(saved: string, edit: NameEdit | undefined): NameEdit {
  if (edit?.base === saved) return edit
  return { base: saved, value: edit && edit.value.trim() !== edit.base ? edit.value : saved }
}

export function editedConfig(
  edit: ConfigEdit | undefined,
  saved: { version: number; settings: unknown } | undefined,
): ConfigEdit | undefined {
  if (edit && (edit.json !== edit.base.json || edit.comment)) return edit
  if (!saved) return undefined
  const json = JSON.stringify(saved.settings, null, 2)
  return { base: { version: saved.version, json }, json, comment: '' }
}

function createDraft() {
  const name = $state<{ renamed: AgentSummary | undefined; saving: boolean }>({
    renamed: undefined,
    saving: false,
  })
  const nameEdit: Kept<NameEdit> = {}
  const draft = $state<{
    edit: ConfigEdit | undefined
    advanced: boolean
    rollback: (RollbackConfigRequest & { agentId: string }) | undefined
    saving: boolean
    reloading: boolean
  }>({
    edit: undefined,
    advanced: false,
    rollback: undefined,
    saving: false,
    reloading: false,
  })
  const avatar = $state<{ choice: AvatarChoice; saving: boolean }>({ choice: {}, saving: false })
  return { draft, name, nameEdit, avatar, writes: requestIds() }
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
