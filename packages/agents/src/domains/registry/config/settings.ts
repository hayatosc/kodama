import * as v from 'valibot'
import type { ModelThinkingLevel, Models } from '@earendil-works/pi-ai'
import { MCP_TOOL_LIMIT } from '../../../protocol.ts'
import type { AgentSettings } from '../../../protocol.ts'
import { UUID_PATTERN } from '../../../shared/uuid.ts'
import { isAgentToolName } from '../../../protocol/tool-policy.ts'
import { parseInput } from '../../../protocol/validation/common.ts'

const MAX_SHARED_SPACES = 8
const spaceMessage =
  'sharedSpaces must be unique names of 1–64 lowercase letters, digits, or hyphens'

export const sharedSpacesSchema = v.pipe(
  v.array(v.pipe(v.string(spaceMessage), v.regex(/^[a-z0-9-]{1,64}$/, spaceMessage)), spaceMessage),
  v.maxLength(MAX_SHARED_SPACES, `sharedSpaces has at most ${MAX_SHARED_SPACES} spaces`),
  v.check((spaces) => new Set(spaces).size === spaces.length, spaceMessage),
)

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
        settings.tools.every((name) => isAgentToolName(name) || names.includes(name))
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

export function parseSettings(models: Models, value: unknown): AgentSettings {
  const schema = agentSettingsSchema(models)
  return parseInput(schema, value)
}
