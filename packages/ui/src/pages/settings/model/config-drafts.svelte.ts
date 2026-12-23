import { requestIds } from './admin.js'
import type { AgentSummary, AvatarChoice, RollbackConfigRequest } from '@kodama/agents/protocol'

export type FieldEdit = { base: string; value: string }
export type ConfigEdit = {
  base: { version: number; json: string }
  json: string
  comment: string
}

export function editedValue(edit: FieldEdit | undefined, saved: string): string {
  if (!edit) return saved
  return edit.base === saved || edit.value.trim() !== edit.base ? edit.value : saved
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
  const name = $state<{
    displayName: FieldEdit | undefined
    slug: FieldEdit | undefined
    renamed: AgentSummary | undefined
    saving: boolean
  }>({ displayName: undefined, slug: undefined, renamed: undefined, saving: false })
  const draft = $state<{
    edit: ConfigEdit | undefined
    rollback: (RollbackConfigRequest & { agentId: string }) | undefined
    saving: boolean
    reloading: boolean
  }>({
    edit: undefined,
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
