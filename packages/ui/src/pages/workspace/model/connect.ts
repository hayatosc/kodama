/**
 * How the workspace turns what `AgentService` returns into what its parts take: registry rows into
 * sidebar rows, the catalog and an agent's settings into tool rows and model options, an edit of
 * those back into settings, and the merged event stream's frames into agent events.
 *
 * @module
 */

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
  unread: Readonly<Record<string, number>>,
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
    unread: unread[agent.agentId] ?? 0,
  }))
}

/** Tools every working agent has through its memory extension; only their policy can change. */
export const MEMORY_TOOLS: readonly { name: string; description: string }[] = [
  { name: 'memory_search', description: '覚えたことを探す（記憶の拡張）' },
  { name: 'remember', description: '覚えておくことを保存する（記憶の拡張）' },
]

/** The tool rows of an agent: every registered tool, then the memory extension's. */
export function toolRows(catalog: AgentCatalog, settings: AgentSettings): AgentTool[] {
  const policy = (name: string, fallback: ToolPolicy = 'allow'): ToolPolicy =>
    settings.toolPolicy?.[name] ?? fallback
  return [
    ...catalog.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      enabled: settings.tools.includes(tool.name),
      policy: policy(tool.name, tool.policy),
    })),
    ...MEMORY_TOOLS.map((tool) => ({
      ...tool,
      enabled: true,
      policy: policy(tool.name),
      locked: true,
    })),
  ]
}

/** The providers of the catalog, in its order. */
export function providerOptions(catalog: AgentCatalog): ComboboxOption[] {
  return [...new Set(catalog.models.map((model) => model.provider))].map((value) => ({ value }))
}

/** The models of one provider; the current model stays listed even if the catalog dropped it. */
export function modelOptions(
  catalog: AgentCatalog,
  provider: string,
  current?: string,
): ComboboxOption[] {
  const options: ComboboxOption[] = catalog.models
    .filter((model) => model.provider === provider)
    .map((model) => ({
      value: model.modelId,
      ...(model.name && model.name !== model.modelId ? { label: model.name } : {}),
    }))
  if (current && !options.some((option) => option.value === current))
    options.unshift({ value: current })
  return options
}

/** What the details pane edits: the model and the tools. */
export type SettingsEdit = {
  provider: string
  modelId: string
  tools: readonly Pick<AgentTool, 'name' | 'enabled' | 'policy' | 'locked'>[]
}

/** The edit as the agent's settings now show it, to tell whether the operator changed anything. */
export function editOf(settings: AgentSettings, tools: readonly AgentTool[]): SettingsEdit {
  return { provider: settings.model.provider, modelId: settings.model.modelId, tools }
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
 * The settings with an edit applied: the model, the enabled registered tools, and every listed
 * tool's policy. Everything else in the version stays as it was.
 */
export function applyEdit(settings: AgentSettings, edit: SettingsEdit): AgentSettings {
  const registered = edit.tools.filter((tool) => tool.locked !== true)
  return {
    ...settings,
    model: { ...settings.model, provider: edit.provider, modelId: edit.modelId },
    tools: registered.filter((tool) => tool.enabled).map((tool) => tool.name),
    toolPolicy: {
      ...settings.toolPolicy,
      ...Object.fromEntries(edit.tools.map((tool) => [tool.name, tool.policy])),
    },
  }
}

/** One event of the merged stream: the agent it came from and its event. */
export type AgentFrame = { agentId: string; event: AgentEvent }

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

/** The first and the longest wait before the event stream is opened again. */
export const RECONNECT_MIN_MS = 1_000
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
