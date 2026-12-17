/**
 * Carries out a `create_agent` call: the new agent starts from the current defaults, with the
 * creator's model unless the request names another, and with the selected permissions.
 * The same checks run before the approval card is shown, so a request
 * that cannot succeed fails at once instead of after the operator approves it.
 *
 * @see docs/agents.md — Creating agents from chat
 * @module
 */
import * as v from 'valibot'
import { auditByOpId } from '../control-plane/audit.service.ts'
import { defaultAgentSettings, parseSettings } from '../control-plane/config.ts'
import { managementDb } from '../control-plane/db.ts'
import { createAgentModels } from '../control-plane/models.ts'
import { findAgentBySlug } from '../control-plane/registry.repository.ts'
import { createAgent } from '../control-plane/workflows/agents.service.ts'
import { findProviderCredential } from '../credentials/vault.repository.ts'
import type { AgentEnv } from '../env.ts'
import { sha256Hex } from '../lib/hash.ts'
import type { AgentPermissions, AgentSettings } from '../protocol.ts'
import type { CreateAgentInput } from '../tools/create-agent.ts'
import { DisplayNameSchema, parseInput, SlugSchema } from '../validation.ts'
import { stableArgsJson } from '../lib/stable-args-json.ts'

const InputSchema = v.strictObject({
  displayName: DisplayNameSchema,
  slug: v.optional(SlugSchema),
  systemPrompt: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(32_768))),
  model: v.optional(v.strictObject({ provider: v.string(), modelId: v.string() })),
  permissions: v.optional(v.picklist(['standard', 'ask', 'web'])),
  extraTools: v.optional(v.array(v.string())),
})

/** A checked `create_agent` request: what to create and what the operator should see. */
type ChatAgentPlan =
  | {
      requestId: string
      displayName: string
      slug?: string
      settings: AgentSettings
      /** The proposed model and permissions for the approval card. */
      summary: string
      /** Approval is bound to all selectable presets. */
      binding: string
      committed: false
    }
  | {
      /** This tool task already created its agent; creating again returns that agent. */
      committed: true
      requestId: string
      displayName: string
    }

/**
 * Check `input` the way creation will, without creating anything. A task that already created its
 * agent is checked for nothing else: the creator's model may have changed since, and the replay
 * only returns that agent.
 *
 * @throws {@link Error} `credential_required:` when the model's provider has no active credential;
 *   {@link TypeError} when the name, slug, model, or tools are invalid, or the slug is taken.
 */
async function planAgentFromChat(
  env: AgentEnv,
  creatorId: string,
  creator: AgentSettings,
  value: unknown,
  taskId: string,
  approvedPermissions?: AgentPermissions,
): Promise<ChatAgentPlan> {
  const input = parseInput(InputSchema, value)
  const db = managementDb(env.MANAGEMENT_DB)
  const requestId = `chat-${(await sha256Hex(`${creatorId}:${taskId}`)).slice(0, 48)}`
  if ((await auditByOpId(db, `agent.create:${requestId}`)) !== undefined)
    return { committed: true, requestId, displayName: input.displayName }
  const model = input.model ?? creator.model
  if ((await findProviderCredential(db, model.provider))?.status !== 'active')
    throw new Error(
      `credential_required: no ${model.provider} credential is registered; ask the operator to register one in Settings or choose another model`,
    )
  const models = createAgentModels()
  const preset = (permissions: AgentPermissions) =>
    parseSettings(models, {
      ...defaultAgentSettings(env, permissions),
      model,
      ...(input.systemPrompt === undefined ? {} : { systemPrompt: input.systemPrompt }),
    })
  // Bind every selectable configuration, not just the model's proposal: the operator can
  // choose another preset after precheck, and defaults may change before the retry.
  const choices = { standard: preset('standard'), ask: preset('ask'), web: preset('web') }
  if (input.extraTools?.some((name) => !choices.standard.tools.includes(name)))
    throw new TypeError('Unknown extra tool')
  const permissions = approvedPermissions ?? input.permissions ?? 'standard'
  const settings = choices[permissions]
  if (input.slug !== undefined && (await findAgentBySlug(db, input.slug)))
    throw new TypeError(`slug ${input.slug} is taken`)
  return {
    requestId,
    displayName: input.displayName,
    ...(input.slug === undefined ? {} : { slug: input.slug }),
    settings,
    binding: await sha256Hex(stableArgsJson(choices)),
    committed: false,
    summary: `New agent: model ${model.provider}/${model.modelId}, permissions ${permissions}.`,
  }
}

/**
 * Check a `create_agent` request before it is deferred for approval.
 *
 * @returns What the new agent gets, to show on the approval card, the digest of its settings that
 *   the approval is bound to, and whether this tool task already created it: a task replayed after
 *   its creation committed returns that agent instead of asking again, and no other task can.
 * @throws As {@link createAgentFromChat} would.
 */
export async function checkAgentFromChat(
  env: AgentEnv,
  creatorId: string,
  creator: AgentSettings,
  input: unknown,
  taskId: string,
): Promise<{ detail: string; binding: string; committed: boolean }> {
  const plan = await planAgentFromChat(env, creatorId, creator, input, taskId)
  if (plan.committed)
    return { detail: 'This task already created its agent.', binding: '', committed: true }
  return { detail: plan.summary, binding: plan.binding, committed: false }
}

/**
 * Create the agent `input` describes on behalf of `creatorId`, idempotently per tool task.
 *
 * @param approved The binding of the approval this call runs under, if it ran under one.
 * @returns The new registry row as JSON for the model.
 * @throws {@link Error} `credential_required:` when the model's provider has no active credential;
 *   {@link TypeError} when the name, slug, model, or tools are invalid, the slug is taken, or the
 *   settings differ from the approved ones.
 */
export async function createAgentFromChat(
  env: AgentEnv,
  creatorId: string,
  creator: AgentSettings,
  input: CreateAgentInput,
  taskId: string,
  approved?: string,
  beforeCreate?: () => void,
  approvedPermissions?: AgentPermissions,
): Promise<string> {
  const plan = await planAgentFromChat(env, creatorId, creator, input, taskId, approvedPermissions)
  if (!plan.committed && approved !== undefined && approved !== plan.binding)
    throw new TypeError(
      "create_agent_changed: this agent's model or tools changed after the operator approved; call create_agent again to ask for a new approval",
    )
  beforeCreate?.()
  const created = await createAgent(
    {
      env,
      db: managementDb(env.MANAGEMENT_DB),
      models: createAgentModels(),
      source: 'system',
      now: Date.now(),
    },
    {
      requestId: plan.requestId,
      displayName: plan.displayName,
      ...(plan.committed
        ? {}
        : { ...(plan.slug === undefined ? {} : { slug: plan.slug }), settings: plan.settings }),
    },
    false,
    creatorId,
    beforeCreate,
  )
  return JSON.stringify({
    agentId: created.agentId,
    displayName: created.displayName,
    ...(created.slug === undefined ? {} : { slug: created.slug }),
    status: created.status,
  })
}
