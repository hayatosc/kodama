import * as v from 'valibot'
import { AgentDoc, configure, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { Harness, AgentChange } from '@earendil-works/pi-durable'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { ModelThinkingLevel } from '@earendil-works/pi-ai'
import type { Models } from '@earendil-works/pi-ai'
import type { AgentEnv } from '../env.ts'
import { MCP_TOOL_LIMIT } from '../protocol.ts'
import type { AgentConfig, AgentPermissions, AgentSettings, MemoryPolicy } from '../protocol.ts'
import { UUID_PATTERN } from '../lib/uuid.ts'
import { FLEET_TOOL_NAMES } from '../tools/fleet.ts'
import { agentTools, isRegisteredTool, resolveTools } from '../tools/index.ts'
import { parseInput } from '../validation.ts'
import { WORKSPACE_DISCOVERY_TOOLS } from '../lib/workspace-discovery-tools.ts'
import { HANDOFF_TOOLS } from '../lib/handoff-tools.ts'

export type DefaultModelEnv = Pick<AgentEnv, 'DEFAULT_MODEL_PROVIDER' | 'DEFAULT_MODEL_ID'> & {
  OPENAI_BASE_URL?: string
}

const THINKING_LEVELS = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const satisfies readonly ModelThinkingLevel[]
const SYSTEM_PROMPT_MAX_LENGTH = 64_000

const WEB_TOOLS = ['web_search', 'web_fetch']
const DEFAULT_CAPABILITY_TOOLS = [
  ...WEB_TOOLS,
  'execute_code',
  'create_artifact',
  'read_artifact',
  'list_artifacts',
  'delete_artifact',
  'contact_agent',
  'list_contacts',
  'contact_status',
  'contact_result',
  'discover_agents',
  'schedule_task',
  'list_scheduled_tasks',
  'update_scheduled_task',
  'cancel_scheduled_task',
  'create_agent',
  ...FLEET_TOOL_NAMES,
  ...WORKSPACE_DISCOVERY_TOOLS,
  ...HANDOFF_TOOLS,
]

const STANDARD_OVERRIDES: Record<string, 'auto'> = {
  create_agent: 'auto',
  delete_artifact: 'auto',
  contact_agent: 'auto',
  schedule_task: 'auto',
  update_scheduled_task: 'auto',
  cancel_scheduled_task: 'auto',
  update_agent_config: 'auto',
  manage_agent_schedule: 'auto',
}

export function standardToolPolicy(name: string): 'auto' | undefined {
  return STANDARD_OVERRIDES[name]
}

export function defaultAgentConfig(env: DefaultModelEnv): AgentConfig {
  return {
    model: { provider: env.DEFAULT_MODEL_PROVIDER, modelId: env.DEFAULT_MODEL_ID },
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    thinkingLevel: 'off',
    tools: ['current_time', 'send_outbox', 'mcp_registration', ...DEFAULT_CAPABILITY_TOOLS],
    sharedSpaces: [...DEFAULT_SHARED_SPACES],
  }
}

export function legacyDefaultTools(): string[] {
  const later = new Set<string>([
    ...FLEET_TOOL_NAMES,
    ...WORKSPACE_DISCOVERY_TOOLS,
    ...HANDOFF_TOOLS,
  ])
  return [
    'current_time',
    'send_outbox',
    'mcp_registration',
    ...DEFAULT_CAPABILITY_TOOLS.filter((tool) => !later.has(tool)),
  ]
}

const DEFAULT_SHARED_SPACES: readonly string[] = ['global']
const MAX_SHARED_SPACES = 8
const spaceMessage =
  'sharedSpaces must be unique names of 1–64 lowercase letters, digits, or hyphens'

const sharedSpacesSchema = v.pipe(
  v.array(v.pipe(v.string(spaceMessage), v.regex(/^[a-z0-9-]{1,64}$/, spaceMessage)), spaceMessage),
  v.maxLength(MAX_SHARED_SPACES, `sharedSpaces has at most ${MAX_SHARED_SPACES} spaces`),
  v.check((spaces) => new Set(spaces).size === spaces.length, spaceMessage),
)

const modelMessage = 'Expected a model with a provider and modelId'
const settingsMessage = 'Expected agent settings with schemaVersion 1'
const TOOL_NAME = /^[a-z0-9_]{1,64}$/
const LABEL = /^[a-z0-9-]{1,32}$/
const MAX_LABELS = 16
const DESCRIPTION_MAX_LENGTH = 1_000

function storedSettingsSchema() {
  const credentialId = v.pipe(v.string(), v.regex(UUID_PATTERN, 'Credential IDs must be UUIDs'))
  return v.pipe(
    v.strictObject(
      {
        disabledMcpServerIds: v.optional(v.array(credentialId)),
        mcp: v.optional(
          v.pipe(
            v.array(
              v.strictObject({
                serverId: credentialId,
                serverRevision: v.pipe(v.number(), v.integer(), v.minValue(1)),
                toolId: credentialId,
                modelName: v.pipe(v.string(), v.regex(/^mcp_[a-f0-9]{20}_[a-f0-9]{20}$/u)),
                digest: v.pipe(v.string(), v.regex(/^[a-f0-9]{64}$/u)),
                credentialId,
                readOnly: v.optional(v.boolean()),
              }),
            ),
            v.maxLength(MCP_TOOL_LIMIT),
          ),
        ),
        schemaVersion: v.literal(SETTINGS_SCHEMA_VERSION, 'schemaVersion must be 1'),
        model: v.strictObject({ provider: v.string(), modelId: v.string() }, modelMessage),
        systemPrompt: v.pipe(
          v.string(),
          v.maxLength(
            SYSTEM_PROMPT_MAX_LENGTH,
            `systemPrompt must be a string of at most ${SYSTEM_PROMPT_MAX_LENGTH} characters`,
          ),
        ),
        thinkingLevel: v.picklist(THINKING_LEVELS, 'Invalid thinkingLevel'),
        tools: v.pipe(
          v.array(v.string(), 'tools must be an array'),
          v.check(
            (tools) => new Set(tools).size === tools.length,
            'tools must contain unique tool names',
          ),
        ),
        webSearchRoute: v.optional(v.picklist(['auto', 'keyless'])),
        sharedSpaces: sharedSpacesSchema,
        description: v.optional(
          v.pipe(
            v.string(),
            v.maxLength(
              DESCRIPTION_MAX_LENGTH,
              `description has at most ${DESCRIPTION_MAX_LENGTH} characters`,
            ),
          ),
        ),
        labels: v.optional(
          v.pipe(
            v.array(
              v.pipe(
                v.string(),
                v.regex(LABEL, 'Labels are 1–32 lowercase letters, digits, or hyphens'),
              ),
            ),
            v.maxLength(MAX_LABELS, `labels has at most ${MAX_LABELS} labels`),
            v.check((labels) => new Set(labels).size === labels.length, 'labels must be unique'),
          ),
        ),
        memoryPolicy: v.strictObject(
          { extract: v.boolean(), remember: v.boolean() },
          'memoryPolicy must have extract and remember',
        ),
        toolPolicy: v.optional(
          v.record(
            v.pipe(v.string(), v.regex(TOOL_NAME, 'toolPolicy keys must be tool names')),
            v.picklist(
              ['allow', 'ask', 'auto', 'deny'],
              'toolPolicy values must be allow, ask, auto, or deny',
            ),
          ),
        ),
        preset: v.optional(
          v.strictObject({
            id: v.pipe(v.string(), v.regex(/^[a-z0-9-]{1,64}$/, 'Invalid preset ID')),
            version: v.pipe(v.number(), v.integer(), v.minValue(1)),
          }),
        ),
      },
      settingsMessage,
    ),
    v.check((settings) => {
      const names = settings.mcp?.map((tool) => tool.modelName) ?? []
      return (
        !settings.mcp?.some(
          (entry) =>
            settings.disabledMcpServerIds?.includes(entry.serverId) &&
            settings.tools.includes(entry.modelName),
        ) &&
        new Set(names).size === names.length &&
        new Set(settings.mcp?.map((tool) => tool.toolId)).size === (settings.mcp?.length ?? 0) &&
        settings.tools.every((name) => isRegisteredTool(name) || names.includes(name))
      )
    }, 'Unknown tool or duplicate MCP selection'),
  ) satisfies v.GenericSchema<unknown, AgentSettings>
}

export function parseStoredSettings(value: unknown): AgentSettings {
  return parseInput(storedSettingsSchema(), value)
}

export function agentSettingsSchema(models: Models) {
  return v.pipe(
    storedSettingsSchema(),
    v.check(
      ({ model }) => models.getModel(model.provider, model.modelId) !== undefined,
      (issue) => `Unknown model: ${issue.input.model.provider}/${issue.input.model.modelId}`,
    ),
  )
}

export const SETTINGS_SCHEMA_VERSION = 1

const DEFAULT_MEMORY_POLICY: MemoryPolicy = { extract: true, remember: true }

export function defaultAgentSettings(
  env: DefaultModelEnv,
  permissions: AgentPermissions = 'standard',
): AgentSettings {
  const toolPolicy =
    permissions === 'ask'
      ? Object.fromEntries(DEFAULT_CAPABILITY_TOOLS.map((name) => [name, 'ask' as const]))
      : { ...STANDARD_OVERRIDES }
  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    ...defaultAgentConfig(env),
    memoryPolicy: { ...DEFAULT_MEMORY_POLICY },
    ...(permissions === 'web' && { tools: ['current_time', 'send_outbox', ...WEB_TOOLS] }),
    toolPolicy,
  }
}

export function parseSettings(models: Models, value: unknown): AgentSettings {
  const schema = agentSettingsSchema(models)
  return parseInput(schema, value)
}

function toolChange(
  selected: readonly string[],
  mcp: AgentConfig['mcp'] = [],
): AgentChange['tools'] {
  resolveTools(selected.filter((name) => !mcp.some((tool) => tool.modelName === name)))
  return { remove: agentTools.filter((tool) => !selected.includes(tool.name)) }
}

export function agentChange(config: AgentConfig): AgentChange {
  return {
    model: config.model,
    instructions: config.systemPrompt,
    thinkingLevel: config.thinkingLevel,
    tools: toolChange(config.tools, config.mcp),
  }
}

function selectedTools(
  stored: string[] | { remove: string[] },
  mcp: AgentConfig['mcp'] = [],
): string[] {
  const names = [...agentTools.map((tool) => tool.name), ...mcp.map((tool) => tool.modelName)]
  if (Array.isArray(stored)) return names.filter((name) => stored.includes(name))
  return names.filter((name) => !stored.remove.includes(name))
}

export async function initializeAgentConfig(
  harness: Harness,
  defaults: AgentConfig,
  applied?: AgentSettings,
): Promise<void> {
  await harness.commit(async (tx) => {
    const state = await tx.doc(AgentDoc, ROOT_CONVERSATION_ID)
    if (state.instructions === undefined) {
      await configure(tx, ROOT_CONVERSATION_ID, { instructions: defaults.systemPrompt })
    }
    if (applied) {
      await configure(tx, ROOT_CONVERSATION_ID, { tools: toolChange(applied.tools, applied.mcp) })
    } else if (Array.isArray(state.tools)) {
      await configure(tx, ROOT_CONVERSATION_ID, { tools: toolChange(selectedTools(state.tools)) })
    }
  }, BACKGROUND_CONTEXT)
}

async function readAgentConfig(
  harness: Harness,
  sharedSpaces: readonly string[],
  mcp: AgentConfig['mcp'] = [],
): Promise<AgentConfig> {
  const state = await harness.snapshot(AgentDoc, ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT)
  if (!state?.model || state.instructions === undefined || !state.thinkingLevel) {
    throw new Error('Agent configuration is incomplete')
  }
  return {
    model: { ...state.model },
    systemPrompt: state.instructions,
    thinkingLevel: state.thinkingLevel,
    tools: state.tools ? selectedTools(state.tools, mcp) : [],
    ...(mcp.length ? { mcp } : {}),
    sharedSpaces: [...sharedSpaces],
  }
}

export const SHARED_SPACES_KEY = 'kodama:shared-spaces'

export async function readSharedSpaces(
  storage: DurableObjectStorage,
  defaults: readonly string[],
): Promise<string[]> {
  const stored = v.safeParse(sharedSpacesSchema, await storage.get(SHARED_SPACES_KEY))
  return stored.success ? stored.output : [...defaults]
}

const DEFAULT_SYSTEM_PROMPT = 'You are a helpful and concise assistant.'

export interface ConfigStore {
  harness: Harness
  storage: DurableObjectStorage
  defaults: AgentConfig
  mcp?: AgentConfig['mcp']
}

export async function readConfig(store: ConfigStore): Promise<AgentConfig> {
  const spaces = await readSharedSpaces(store.storage, store.defaults.sharedSpaces)
  return readAgentConfig(store.harness, spaces, store.mcp)
}
