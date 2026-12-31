import { isAgentEvent, isWorkspaceStreamEvent } from '@kodama/agents/events'
import { on } from 'svelte/events'
import {
  agentIdentity,
  isListed,
  isReadable,
  runStateOf,
  type AgentPose,
} from '#entities/agent/index.js'
import type { ComboboxOption } from '#shared/ui/combobox/index.js'
import type { SidebarAgent } from '#widgets/agent-sidebar/index.js'
import type { AgentTool, ToolPolicy } from '#widgets/profile-panel/index.js'
import type {
  AgentCatalog,
  AgentEvent,
  AgentSettings,
  AgentSummary,
  WorkspaceStreamEvent,
} from '@kodama/agents/protocol'

export function streamKeyOf(agents: readonly AgentSummary[]): string {
  return agents
    .filter((agent) => agent.kind === 'working' && isReadable(agent.status))
    .map((agent) => agent.agentId)
    .toSorted()
    .join(',')
}

export function selectedAgentOf(
  rows: readonly Pick<SidebarAgent, 'agentId'>[],
  chosen: string | undefined,
  main: string | undefined,
): string | undefined {
  return chosen !== undefined && rows.some((row) => row.agentId === chosen) ? chosen : main
}

const RESTING_LINE: Partial<Record<AgentSummary['status'], string>> = {
  provisioning: '準備中',
  pausing: '一時停止しています',
  paused: '一時停止中',
  archived: 'アーカイブ済み',
}

const DEDICATED_LINE = '記憶をまとめる係です'

function restingPose(status: AgentSummary['status']): AgentPose {
  if (status === 'paused' || status === 'pausing') return 'paused'
  if (status === 'archived') return 'sleep'
  return 'idle'
}

export function sidebarRows(
  agents: readonly AgentSummary[],
  unread: Readonly<Record<string, number | null>>,
  mainAgentId: string | undefined,
  waiting: readonly string[] = [],
): SidebarAgent[] {
  const awaiting = new Set(waiting)
  return agents.filter(isListed).map((agent) => ({
    agentId: agent.agentId,
    kind: agent.kind,
    displayName: agent.displayName,
    status: runStateOf(agent.status),
    avatar: {
      ...agentIdentity(
        agent.agentId,
        { kind: agent.kind, main: agent.agentId === mainAgentId },
        agent.avatar,
      ),
      pose: restingPose(agent.status),
    },
    latest: RESTING_LINE[agent.status] ?? (agent.kind === 'dedicated' ? DEDICATED_LINE : ''),
    latestAt: new Date(agent.updatedAt).toISOString(),
    awaitingReply: awaiting.has(agent.agentId),
    unread: unread[agent.agentId] === null ? null : (unread[agent.agentId] ?? 0),
  }))
}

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
  const options: ComboboxOption[] = [...providers].map((value) => {
    const label = catalog.providerNames?.[value]
    return label ? { value, label } : { value }
  })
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

const FALLBACK_POLICIES: Record<string, 'ask' | 'auto'> = {
  create_agent: 'auto',
  delete_artifact: 'ask',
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
    const fallback = FALLBACK_POLICIES[tool.name] ?? 'allow'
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

export function sendRefusal(
  agent: Pick<AgentSummary, 'kind' | 'status'> | undefined,
): string | undefined {
  if (!agent) return undefined
  if (agent.kind === 'dedicated') return 'このエージェントにはメッセージを送信できません'
  switch (agent.status) {
    case 'active':
      return undefined
    case 'provisioning':
      return '準備中のため送信できません'
    case 'pausing':
    case 'paused':
      return '一時停止中のため送信できません'
    case 'archived':
      return 'アーカイブ済みのため送信できません'
    default:
      return '削除済みのため送信できません'
  }
}

type AgentFrame = { agentId: string; event: AgentEvent }

export function parseAgentFrame(data: string): AgentFrame | undefined {
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch {
    return undefined
  }
  if (typeof value !== 'object' || value === null) return undefined
  if (!('agentId' in value) || typeof value.agentId !== 'string') return undefined
  if (!('event' in value) || !isAgentEvent(value.event)) return undefined
  return { agentId: value.agentId, event: value.event }
}

export function streamOpenDuration(
  source: EventTarget,
  now = () => performance.now(),
): () => number {
  let openedAt: number | undefined
  on(source, 'open', () => {
    openedAt = now()
  })
  return () => (openedAt === undefined ? 0 : now() - openedAt)
}

const RECONNECT_MIN_MS = 1_000
export const RECONNECT_MAX_MS = 30_000
export const HEALTHY_STREAM_MS = 10_000

export function reconnectDelay(previousMs: number, openMs: number): number {
  if (openMs >= HEALTHY_STREAM_MS) return RECONNECT_MIN_MS
  return Math.min(Math.max(previousMs * 2, RECONNECT_MIN_MS), RECONNECT_MAX_MS)
}

export function shownSettings<T extends { agentId: string }>(
  saved: T | undefined,
  agentId: string | undefined,
): T | undefined {
  return saved !== undefined && saved.agentId === agentId ? saved : undefined
}

export function parseWorkspaceFrame(data: string): WorkspaceStreamEvent | undefined {
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch {
    return undefined
  }
  return isWorkspaceStreamEvent(value) ? value : undefined
}

export function streamKeyFor(
  agentKey: string,
  workspaceId: string | undefined,
  hasWorkspaceHandler: boolean,
): string {
  if (!agentKey && workspaceId === undefined && !hasWorkspaceHandler) return ''
  return `${agentKey}|ws:${workspaceId ?? ''}`
}
