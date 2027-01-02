import { isJsonValue, type JsonValue } from '@earendil-works/chord/json'
import type { AssistantMessage, JsonObject } from '@earendil-works/pi-ai'
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai/models'
import { raceWithAbortSignal } from '@earendil-works/pi-ai/utils/abort'
import * as v from 'valibot'
import { createCredentialStore } from '../credentials/store.ts'
import { openaiBaseUrl, type AgentEnv } from '../../env.ts'
import { deadline } from '../../shared/deadline.ts'
import { isRecord } from '../../shared/record.ts'
import type { ReviewSettings, ReviewTurnRequest } from '../../protocol.ts'
import { parseInput, ProviderIdSchema } from '../../protocol/validation/common.ts'
import { managementDb } from '../registry/db.ts'
import { createAgentModels } from '../model-catalog/models.ts'

const MODEL_TIMEOUT_MS = 120_000
const MAX_TURN_BYTES = 4 * 1024 * 1024
const toolName = v.picklist(['read', 'grep', 'find', 'ls', 'report', 'finish'])
const jsonObject = v.custom<JsonObject>((value) => isRecord(value) && isJsonValue(value))
const name = v.pipe(v.string(), v.nonEmpty(), v.maxLength(512))
const timestamp = v.pipe(v.number(), v.safeInteger(), v.minValue(0))
const text = v.strictObject({
  type: v.literal('text'),
  text: v.string(),
  textSignature: v.optional(v.string()),
})
const inputContent = v.pipe(
  v.array(
    v.variant('type', [
      text,
      v.strictObject({ type: v.literal('image'), data: v.string(), mimeType: name }),
    ]),
  ),
  v.nonEmpty(),
  v.maxLength(256),
)
const outputContent = v.variant('type', [
  text,
  v.strictObject({
    type: v.literal('thinking'),
    thinking: v.string(),
    thinkingSignature: v.optional(v.string()),
    redacted: v.optional(v.boolean()),
  }),
  v.strictObject({
    type: v.literal('toolCall'),
    id: name,
    name: toolName,
    arguments: jsonObject,
    thoughtSignature: v.optional(v.string()),
    namespace: v.optional(v.string()),
    argumentsError: v.optional(v.string()),
  }),
])
const tokenCounts = {
  input: v.number(),
  output: v.number(),
  cacheRead: v.number(),
  cacheWrite: v.number(),
}
const usage = v.strictObject({
  ...tokenCounts,
  totalTokens: v.number(),
  reasoning: v.optional(v.number()),
  imageOutput: v.optional(v.number()),
  cacheWrite1h: v.optional(v.number()),
  cost: v.strictObject({
    ...tokenCounts,
    total: v.number(),
    totalFromProvider: v.optional(v.boolean()),
  }),
})
const message = v.variant('role', [
  // Tool declarations belong only to the request, not Pi's mid-transcript tool updates.
  v.strictObject({
    role: v.literal('system'),
    content: v.union([v.string(), v.array(text)]),
    timestamp,
  }),
  v.strictObject({
    role: v.literal('user'),
    content: v.union([v.pipe(v.string(), v.nonEmpty()), inputContent]),
    timestamp,
  }),
  v.strictObject({
    role: v.literal('assistant'),
    content: v.pipe(v.array(outputContent), v.maxLength(256)),
    api: name,
    provider: ProviderIdSchema,
    model: name,
    responseId: v.optional(v.string()),
    responseModel: v.optional(v.string()),
    providerThinkingLevel: v.optional(v.string()),
    thinkingLevel: v.optional(
      v.picklist(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
    ),
    usage,
    stopReason: v.picklist(['toolUse', 'stop', 'length']),
    rawStopReason: v.optional(v.string()),
    endTurn: v.optional(v.boolean()),
    timestamp,
    durationMs: v.optional(v.number()),
  }),
  v.strictObject({
    role: v.literal('toolResult'),
    toolCallId: name,
    toolName,
    content: inputContent,
    isError: v.boolean(),
    details: v.optional(v.custom<JsonValue>(isJsonValue)),
    usage: v.optional(usage),
    timestamp,
    durationMs: v.optional(v.number()),
  }),
])
const tool = v.strictObject({
  name: toolName,
  description: v.pipe(v.string(), v.maxLength(8_192)),
  parameters: v.pipe(
    jsonObject,
    v.check(
      (schema) =>
        schema.type === 'object' &&
        (schema.properties === undefined || isRecord(schema.properties)),
    ),
  ),
})
const requestSchema = v.strictObject({
  provider: ProviderIdSchema,
  modelId: name,
  systemPrompt: v.pipe(
    v.string(),
    v.maxLength(64_000),
    v.check((value) => value.trim().length > 0),
  ),
  messages: v.pipe(v.array(message), v.nonEmpty(), v.maxLength(512)),
  tools: v.pipe(
    v.array(tool),
    v.maxLength(toolName.options.length),
    v.check((tools) => new Set(tools.map((item) => item.name)).size === tools.length),
  ),
}) satisfies v.GenericSchema<unknown, ReviewTurnRequest>

function parseReviewTurn(request: unknown): ReviewTurnRequest {
  try {
    const input = parseInput(requestSchema, request)
    if (new TextEncoder().encode(JSON.stringify(input)).byteLength <= MAX_TURN_BYTES) return input
  } catch {
    // Validation errors can include untrusted request values.
  }
  throw new TypeError('review_turn_invalid')
}

export async function reviewTurn(
  env: AgentEnv,
  request: unknown,
  sessionId: string,
  settings: ReviewSettings,
  profile: 'full' | 'batch' | 'incremental' = 'full',
): Promise<AssistantMessage> {
  const { provider, modelId, systemPrompt, messages, tools } = parseReviewTurn(request)
  if (provider !== settings.provider || modelId !== settings.modelId)
    throw new Error('review_model_mismatch')

  const credentials = createCredentialStore(
    managementDb(env.MANAGEMENT_DB),
    async () => 'reviewer',
    () => env.CREDENTIAL_KEK_V1,
  )
  const models = createAgentModels(credentials.store, openaiBaseUrl(env))
  const model = models.getModel(provider, modelId)
  if (!model) throw new Error('review_model_unknown')
  const levels = getSupportedThinkingLevels(model)
  const reasoning =
    profile !== 'full' && levels.includes('low')
      ? 'low'
      : levels.includes('high')
        ? 'high'
        : undefined
  using budget = deadline(MODEL_TIMEOUT_MS)
  let status: number | undefined
  let reason = 'request'
  try {
    const result = await raceWithAbortSignal(
      models.completeSimple(
        model,
        { systemPrompt, messages, tools },
        {
          signal: budget.signal,
          sessionId,
          onResponse(response) {
            status = response.status
          },
          reasoning,
          ...(profile === 'incremental' && {
            maxTokens: model.maxTokens > 0 ? Math.min(model.maxTokens, 8192) : 8192,
          }),
        },
      ),
      budget.signal,
    )
    if (
      result.stopReason === 'stop' ||
      result.stopReason === 'toolUse' ||
      result.stopReason === 'length'
    ) {
      const {
        diagnostics: _diagnostics,
        errorMessage: _errorMessage,
        deferred: _deferred,
        ...reply
      } = result
      return reply
    }
    reason = result.stopReason
  } catch (error) {
    if (error instanceof Error && error.message.includes('credential_unavailable'))
      reason = 'credential_unavailable'
  }
  console.error('Review inference failed', {
    provider,
    modelId,
    status,
    reason: budget.signal.aborted ? 'timeout' : reason,
  })
  throw new Error(budget.signal.aborted ? 'review_turn_timeout' : 'review_turn_failed')
}
