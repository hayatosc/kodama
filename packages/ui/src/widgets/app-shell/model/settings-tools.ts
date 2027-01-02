import type { ComboboxOption } from '#shared/ui/combobox/index.js'
import type { AgentTool, ToolPolicy } from '#widgets/profile-panel/@x/app-shell.js'
import type { AgentCatalog, AgentSettings } from '@kodama/agents/protocol'

const MEMORY_TOOLS: readonly { name: string; description: string }[] = [
  { name: 'memory_search', description: '記憶を検索する（記憶の拡張）' },
  { name: 'remember', description: '記憶を保存する（記憶の拡張）' },
  { name: 'history_search', description: '会話履歴を検索する' },
  { name: 'skill_read', description: 'スキルを読む' },
  { name: 'task_write', description: 'タスクを更新する' },
  { name: 'task_read', description: 'タスクを読む' },
]

const mcpRowName = (serverId: string) => `mcp-server:${serverId}`

export function refreshMcpLabels(
  rows: AgentTool[],
  servers: readonly { serverId: string; name: string }[] = [],
): AgentTool[] {
  const names = new Map(servers.map(({ serverId, name }) => [mcpRowName(serverId), name]))
  return rows.map((row) => {
    const description = row.external && names.get(row.name)
    return description && description !== row.description ? { ...row, description } : row
  })
}

function writeConfirmation(
  settings: AgentSettings,
  serverId: string,
): AgentTool['writeConfirmation'] {
  const writes = settings.mcp?.filter(
    (tool) =>
      tool.serverId === serverId &&
      tool.readOnly === false &&
      settings.toolPolicy?.[tool.modelName] !== 'deny',
  )
  if (!writes?.length) return undefined
  const asks = writes.filter((tool) => settings.toolPolicy?.[tool.modelName] === 'ask').length
  return asks === 0 ? 'auto' : asks === writes.length ? 'ask' : 'mixed'
}

export function toolRows(
  catalog: AgentCatalog,
  settings: AgentSettings,
  servers: readonly { serverId: string; name: string }[] = [],
): AgentTool[] {
  const policy = (name: string, fallback: ToolPolicy = 'allow'): ToolPolicy =>
    settings.toolPolicy?.[name] ?? fallback
  return [
    ...catalog.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      enabled: settings.tools.includes(tool.name),
      policy: policy(tool.name, tool.policy),
      ...(tool.standardPolicy && { standardPolicy: tool.standardPolicy }),
    })),
    ...MEMORY_TOOLS.map((tool) => ({
      ...tool,
      enabled: tool.name !== 'remember' || settings.memoryPolicy.remember,
      policy: policy(tool.name),
      locked: true,
    })),
    ...servers
      .filter(({ serverId }) => settings.mcp?.some((tool) => tool.serverId === serverId))
      .map(({ serverId, name }) => ({
        name: mcpRowName(serverId),
        description: name,
        enabled: !settings.disabledMcpServerIds?.includes(serverId),
        policy: 'allow' as const,
        external: true,
        writeConfirmation: writeConfirmation(settings, serverId),
      })),
  ]
}

export function providerOptions(catalog: AgentCatalog, saved?: string): ComboboxOption[] {
  const providers = new Set(catalog.models.map((model) => model.provider))
  const options: ComboboxOption[] = [...providers].map((value) => ({ value }))
  if (saved && !providers.has(saved)) options.unshift({ value: saved, disabled: true })
  return options
}

type SavedModel = { provider: string; modelId: string }

export function modelOptions(
  catalog: AgentCatalog,
  provider: string,
  saved?: SavedModel,
): ComboboxOption[] {
  const options: ComboboxOption[] = catalog.models
    .filter((model) => model.provider === provider)
    .map((model) => ({
      value: model.modelId,
      ...(model.name && model.name !== model.modelId ? { label: model.name } : {}),
    }))
  if (saved?.provider === provider && !options.some((option) => option.value === saved.modelId))
    options.unshift({ value: saved.modelId, disabled: true })
  return options
}

export function modelFor(catalog: AgentCatalog, provider: string, modelId: string): string {
  const options = modelOptions(catalog, provider)
  if (options.some((option) => option.value === modelId)) return modelId
  return options[0]?.value ?? modelId
}

export function isSavable(catalog: AgentCatalog, edit: SettingsEdit): boolean {
  return catalog.models.some(
    (model) => model.provider === edit.provider && model.modelId === edit.modelId,
  )
}

type SettingsEdit = {
  provider: string
  modelId: string
  tools: readonly Pick<AgentTool, 'name' | 'enabled' | 'policy' | 'locked' | 'writeConfirmation'>[]
}

export function editOf(settings: AgentSettings, tools: readonly AgentTool[]): SettingsEdit {
  return { provider: settings.model.provider, modelId: settings.model.modelId, tools }
}

type PaneEdit = { provider: string; modelId: string; tools: AgentTool[] }

export function rebaseEdit(base: PaneEdit, draft: PaneEdit, latest: PaneEdit): PaneEdit {
  const original = new Map(base.tools.map((row) => [row.name, row]))
  const edited = new Map(draft.tools.map((row) => [row.name, row]))
  const model = base.provider !== draft.provider || base.modelId !== draft.modelId ? draft : latest
  return {
    provider: model.provider,
    modelId: model.modelId,
    tools: latest.tools.map((row) => {
      const before = original.get(row.name)
      const after = edited.get(row.name)
      if (!before || !after) return row
      if (row.external)
        return {
          ...row,
          enabled: before.enabled === after.enabled ? row.enabled : after.enabled,
          writeConfirmation:
            row.writeConfirmation !== undefined &&
            before.writeConfirmation !== after.writeConfirmation
              ? after.writeConfirmation
              : row.writeConfirmation,
        }
      return {
        ...row,
        enabled:
          (!row.locked || row.name === 'remember') && before.enabled !== after.enabled
            ? after.enabled
            : row.enabled,
        policy: before.policy !== after.policy ? after.policy : row.policy,
      }
    }),
  }
}

export function sameEdit(a: SettingsEdit, b: SettingsEdit): boolean {
  const key = (edit: SettingsEdit) =>
    JSON.stringify([
      edit.provider,
      edit.modelId,
      edit.tools.map((tool) => [tool.name, tool.enabled, tool.policy, tool.writeConfirmation]),
    ])
  return key(a) === key(b)
}

export function applyEdit(settings: AgentSettings, edit: SettingsEdit): AgentSettings {
  const external = new Set(settings.mcp?.map((selection) => selection.modelName))
  const editable = edit.tools.filter(
    (tool) =>
      !tool.name.startsWith('mcp-server:') &&
      !external.has(tool.name) &&
      (!tool.locked || MEMORY_TOOLS.some(({ name }) => name === tool.name)),
  )
  const registered = editable.filter((tool) => tool.locked !== true)
  const enabled = new Set(settings.tools)
  for (const tool of registered) {
    if (tool.enabled) enabled.add(tool.name)
    else enabled.delete(tool.name)
  }
  const disabled = new Set(settings.disabledMcpServerIds)
  const toolPolicy = { ...settings.toolPolicy }
  for (const { serverId, modelName, readOnly } of settings.mcp ?? []) {
    const row = edit.tools.find((tool) => tool.name === mcpRowName(serverId))
    if (!row) continue
    const choice = row.writeConfirmation
    if (
      readOnly === false &&
      toolPolicy[modelName] !== 'deny' &&
      (choice === 'auto' || choice === 'ask') &&
      choice !== writeConfirmation(settings, serverId)
    )
      toolPolicy[modelName] = choice
    if (row.enabled === !settings.disabledMcpServerIds?.includes(serverId)) continue
    if (row.enabled) {
      disabled.delete(serverId)
      enabled.add(modelName)
    } else {
      disabled.add(serverId)
      enabled.delete(modelName)
    }
  }
  const remember = editable.find((tool) => tool.name === 'remember')
  for (const tool of editable) {
    const fallback =
      tool.name === 'create_agent' || tool.name === 'delete_artifact' ? 'ask' : 'allow'
    if ((toolPolicy[tool.name] ?? fallback) !== tool.policy) toolPolicy[tool.name] = tool.policy
  }
  return {
    ...settings,
    model: { ...settings.model, provider: edit.provider, modelId: edit.modelId },
    tools: [...enabled],
    ...((disabled.size > 0 || settings.disabledMcpServerIds) && {
      disabledMcpServerIds: [...disabled],
    }),
    ...(remember && { memoryPolicy: { ...settings.memoryPolicy, remember: remember.enabled } }),
    ...(Object.keys(toolPolicy).length && { toolPolicy }),
  }
}
