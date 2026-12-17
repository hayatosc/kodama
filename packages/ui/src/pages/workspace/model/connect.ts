/**
 * How the workspace turns what `AgentService` returns into what its parts take: registry rows into
 * sidebar rows, the catalog and an agent's settings into tool rows and model options, an edit of
 * those back into settings, and the merged event stream's frames into agent events.
 *
 * @module
 */

import { on } from 'svelte/events'
import { agentColor, isReadable, runStateOf, type AgentPose } from '#entities/agent/index.js'
import type { ComboboxOption } from '#shared/ui/combobox/index.js'
import type { SidebarAgent } from '#widgets/agent-sidebar/index.js'
import type { AgentTool, ToolPolicy } from '#widgets/profile-panel/index.js'
import type { AgentCatalog, AgentEvent, AgentSettings, AgentSummary } from '@kodama/agents/protocol'

/** Registry states the workspace lists; a deleted agent is gone from it. */
export function isListed(agent: Pick<AgentSummary, 'status'>): boolean {
  return agent.status !== 'deleting' && agent.status !== 'deleted'
}

/**
 * What decides the merged event stream's membership: the working agents it subscribes, which are
 * the readable ones. A listed agent that becomes readable, as a provisioning one does, changes it.
 */
export function streamKeyOf(agents: readonly AgentSummary[]): string {
  return agents
    .filter((agent) => agent.kind === 'working' && isReadable(agent.status))
    .map((agent) => agent.agentId)
    .toSorted()
    .join(',')
}

/** The working agent the screen opens on: the seed's `assistant`, or the first working agent. */
export function mainAgentOf(agents: readonly AgentSummary[]): string | undefined {
  const working = agents.filter((agent) => agent.kind === 'working' && isListed(agent))
  return (working.find((agent) => agent.slug === 'assistant') ?? working[0])?.agentId
}

/**
 * The agent the screen shows and every command goes to: the one the operator chose while the
 * registry still lists it, else the main agent. A chosen agent deleted meanwhile is not kept.
 */
export function selectedAgentOf(
  rows: readonly Pick<SidebarAgent, 'agentId'>[],
  chosen: string | undefined,
  main: string | undefined,
): string | undefined {
  return chosen !== undefined && rows.some((row) => row.agentId === chosen) ? chosen : main
}

/** The line a row shows before any event arrives. */
const RESTING_LINE: Partial<Record<AgentSummary['status'], string>> = {
  provisioning: '準備中',
  pausing: '一時停止しています',
  paused: '一時停止中',
  archived: 'アーカイブ済み',
}

/** The pose a registry state rests in. */
function restingPose(status: AgentSummary['status']): AgentPose {
  if (status === 'paused' || status === 'pausing') return 'paused'
  if (status === 'archived') return 'sleep'
  return 'idle'
}

/** The sidebar rows of the listed registry rows, before any event decorates them. */
export function sidebarRows(
  agents: readonly AgentSummary[],
  unread: Readonly<Record<string, number | null>>,
  mainAgentId: string | undefined,
): SidebarAgent[] {
  return agents.filter(isListed).map((agent) => ({
    agentId: agent.agentId,
    kind: agent.kind,
    displayName: agent.displayName,
    ...(agent.slug === undefined ? {} : { slug: agent.slug }),
    status: runStateOf(agent.status),
    avatar: {
      color: agentColor(agent.agentId, {
        kind: agent.kind,
        main: agent.agentId === mainAgentId,
      }),
      pose: restingPose(agent.status),
    },
    latest: RESTING_LINE[agent.status] ?? '',
    latestAt: new Date(agent.updatedAt).toISOString(),
    unread: unread[agent.agentId] === null ? null : (unread[agent.agentId] ?? 0),
  }))
}

/** Extension membership is fixed; the remember gate is a separate memory preference. */
const MEMORY_TOOLS: readonly { name: string; description: string }[] = [
  { name: 'memory_search', description: '記憶を検索する（記憶の拡張）' },
  { name: 'remember', description: '記憶を保存する（記憶の拡張）' },
  { name: 'history_search', description: '会話履歴を検索する' },
  { name: 'skill_read', description: 'スキルを読む' },
  { name: 'task_write', description: 'タスクを更新する' },
  { name: 'task_read', description: 'タスクを読む' },
]

/** The tool rows of an agent: registered tools, memory extension tools, and assigned remote tools. */
export function toolRows(catalog: AgentCatalog, settings: AgentSettings): AgentTool[] {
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
    ...(settings.mcp ?? []).map((selection) => ({
      name: selection.modelName,
      description: `MCP · ${selection.toolId}`,
      enabled: settings.tools.includes(selection.modelName),
      policy: policy(selection.modelName),
      external: true,
      locked: true,
    })),
  ]
}

/** The providers of the catalog, in its order. */
export function providerOptions(catalog: AgentCatalog, saved?: string): ComboboxOption[] {
  const providers = new Set(catalog.models.map((model) => model.provider))
  const options: ComboboxOption[] = [...providers].map((value) => ({ value }))
  if (saved && !providers.has(saved)) options.unshift({ value: saved, disabled: true })
  return options
}

/** A model the agent's saved settings name, which stays visible even if the catalog dropped it. */
type SavedModel = { provider: string; modelId: string }

/** The models of one provider, with the saved model first when it is that provider's. */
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

/**
 * The model to select once `provider` is chosen: `modelId` while that provider offers it, else the
 * provider's first model, so a provider and a model of another one are never selected together.
 */
export function modelFor(catalog: AgentCatalog, provider: string, modelId: string): string {
  const options = modelOptions(catalog, provider)
  if (options.some((option) => option.value === modelId)) return modelId
  return options[0]?.value ?? modelId
}

/** Whether the edit's provider offers its model, so the edit can be saved. */
export function isSavable(catalog: AgentCatalog, edit: SettingsEdit): boolean {
  return catalog.models.some(
    (model) => model.provider === edit.provider && model.modelId === edit.modelId,
  )
}

/** What the details pane edits: the model and the tools. */
type SettingsEdit = {
  provider: string
  modelId: string
  tools: readonly Pick<AgentTool, 'name' | 'enabled' | 'policy' | 'locked'>[]
}

/** The edit as the agent's settings now show it, to tell whether the operator changed anything. */
export function editOf(settings: AgentSettings, tools: readonly AgentTool[]): SettingsEdit {
  return { provider: settings.model.provider, modelId: settings.model.modelId, tools }
}

type PaneEdit = { provider: string; modelId: string; tools: AgentTool[] }

/** Reapplies only the controls changed since `base`, keeping the latest rows and assignments. */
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
      if (!before || !after || before.external || after.external || row.external) return row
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

/** Whether two edits ask for the same settings. */
export function sameEdit(a: SettingsEdit, b: SettingsEdit): boolean {
  const key = (edit: SettingsEdit) =>
    JSON.stringify([
      edit.provider,
      edit.modelId,
      edit.tools.map((tool) => [tool.name, tool.enabled, tool.policy]),
    ])
  return key(a) === key(b)
}

/**
 * The settings with an edit applied: the model, which of the listed registered tools are enabled,
 * and the listed local tools' policies. External selections and their policies stay as they were.
 */
export function applyEdit(settings: AgentSettings, edit: SettingsEdit): AgentSettings {
  const external = new Set(settings.mcp?.map((selection) => selection.modelName))
  const editable = edit.tools.filter(
    (tool) =>
      !external.has(tool.name) &&
      (!tool.locked || MEMORY_TOOLS.some(({ name }) => name === tool.name)),
  )
  const registered = editable.filter((tool) => tool.locked !== true)
  const enabled = new Set(settings.tools)
  for (const tool of registered) {
    if (tool.enabled) enabled.add(tool.name)
    else enabled.delete(tool.name)
  }
  const remember = editable.find((tool) => tool.name === 'remember')
  const toolPolicy = { ...settings.toolPolicy }
  for (const tool of editable) {
    const fallback = tool.name === 'create_agent' ? 'ask' : 'allow'
    if ((toolPolicy[tool.name] ?? fallback) !== tool.policy) toolPolicy[tool.name] = tool.policy
  }
  return {
    ...settings,
    model: { ...settings.model, provider: edit.provider, modelId: edit.modelId },
    tools: [...enabled],
    ...(remember && { memoryPolicy: { ...settings.memoryPolicy, remember: remember.enabled } }),
    ...(Object.keys(toolPolicy).length && { toolPolicy }),
  }
}

/** Why the operator cannot write to `agent` now, or `undefined` when they can. */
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

/** One event of the merged stream: the agent it came from and its event. */
type AgentFrame = { agentId: string; event: AgentEvent }

function isAgentEvent(value: unknown): value is AgentEvent {
  return (
    typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string'
  )
}

/** The frame of an `agent` event's data, or `undefined` when it is not one. */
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

/** Measures time spent open on this attempt, excluding its handshake. */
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

/** The first wait before the event stream is opened again. */
const RECONNECT_MIN_MS = 1_000
/** The longest wait before the event stream is opened again. */
export const RECONNECT_MAX_MS = 30_000
/** A connection that stayed open this long was healthy, and the next wait starts over. */
export const HEALTHY_STREAM_MS = 10_000

/**
 * The wait before opening the event stream again, after the previous wait `previousMs` and a
 * connection that stayed open `openMs`. A stream that keeps failing waits twice as long each time.
 */
export function reconnectDelay(previousMs: number, openMs: number): number {
  if (openMs >= HEALTHY_STREAM_MS) return RECONNECT_MIN_MS
  return Math.min(Math.max(previousMs * 2, RECONNECT_MIN_MS), RECONNECT_MAX_MS)
}

/**
 * The settings loaded for `agentId`, or none while another agent's are still held, such as those
 * of an agent deleted just before `agentId` was selected in its place.
 */
export function shownSettings<T extends { agentId: string }>(
  saved: T | undefined,
  agentId: string | undefined,
): T | undefined {
  return saved !== undefined && saved.agentId === agentId ? saved : undefined
}
