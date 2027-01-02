import type {
  AgentConfig,
  AgentPermissions,
  AgentSettings,
  MemoryPolicy,
} from '../../../protocol.ts'
import type { DefaultModelEnv } from '../../../env.ts'
import { WORKSPACE_DISCOVERY_TOOLS, HANDOFF_TOOLS } from '../../../protocol/tool-policy.ts'
import { SETTINGS_SCHEMA_VERSION } from './settings.ts'

const DEFAULT_SYSTEM_PROMPT = 'You are a helpful and concise assistant.'
const DEFAULT_SHARED_SPACES: readonly string[] = ['global']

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
  ...WORKSPACE_DISCOVERY_TOOLS,
  ...HANDOFF_TOOLS,
]

const STANDARD_OVERRIDES: Record<string, 'auto'> = {
  delete_artifact: 'auto',
  contact_agent: 'auto',
  schedule_task: 'auto',
  update_scheduled_task: 'auto',
  cancel_scheduled_task: 'auto',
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
  const discovery = new Set<string>([...WORKSPACE_DISCOVERY_TOOLS, ...HANDOFF_TOOLS])
  return [
    'current_time',
    'send_outbox',
    'mcp_registration',
    ...DEFAULT_CAPABILITY_TOOLS.filter((tool) => !discovery.has(tool)),
  ]
}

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
