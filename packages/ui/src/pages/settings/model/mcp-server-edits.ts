import type { Kept } from '#shared/lib/reconciled.svelte.js'

export type ServerMeta = { name: string; endpoint: string }
export type ToolSelection = { ids: string[]; write: boolean }
export type McpServerEdits = {
  key: string
  meta: { base: ServerMeta; value: ServerMeta }
  tools: { base: ToolSelection; value: ToolSelection }
}

type SavedServer = {
  server: ServerMeta & { serverId: string; revision: number }
  enabledToolIds: readonly string[]
  readOnly: boolean
  tools: readonly { toolId: string; present: boolean; rejection: unknown }[]
}

const sameMeta = (a: ServerMeta, b: ServerMeta) => a.name === b.name && a.endpoint === b.endpoint

export const sameTools = (a: ToolSelection, b: ToolSelection) =>
  a.write === b.write && [...a.ids].sort().join(',') === [...b.ids].sort().join(',')

export function selectableTools(tools: SavedServer['tools']): string[] {
  return tools.filter((tool) => !tool.rejection && tool.present).map((tool) => tool.toolId)
}

export function reconcileServerEdits(
  saved: SavedServer,
  edits: McpServerEdits | undefined,
): McpServerEdits {
  const { serverId, revision, name, endpoint } = saved.server
  const key = `${serverId}:${revision}`
  const meta = { name, endpoint }
  const tools = { ids: [...saved.enabledToolIds], write: !saved.readOnly }
  const current = edits?.key === key ? edits : undefined
  const metaEdited = current && !sameMeta(current.meta.value, current.meta.base)
  const toolsEdited = current && !sameTools(current.tools.value, current.tools.base)
  const selectable = selectableTools(saved.tools)
  return {
    key,
    meta: { base: meta, value: metaEdited ? current.meta.value : meta },
    tools: {
      base: tools,
      value: toolsEdited
        ? {
            ids: current.tools.value.ids.filter((id) => selectable.includes(id)),
            write: current.tools.value.write,
          }
        : tools,
    },
  }
}

export function createServerDrafts() {
  const drafts = new Map<string, Kept<McpServerEdits>>()
  return (serverId: string): Kept<McpServerEdits> => {
    const draft = drafts.get(serverId) ?? {}
    drafts.set(serverId, draft)
    return draft
  }
}
