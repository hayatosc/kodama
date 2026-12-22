import * as v from 'valibot'
import { auditByOpId } from '../control-plane/audit.service.ts'
import { defaultAgentSettings, parseSettings } from '../control-plane/config.ts'
import { managementDb } from '../control-plane/db.ts'
import { createAgentModels } from '../control-plane/models.ts'
import { findAgentBySlug } from '../control-plane/registry.repository.ts'
import { createAgent, getConfig } from '../control-plane/workflows/agents.service.ts'
import type { ManagementCall } from '../control-plane/workflows/agents.service.ts'
import { findProviderCredential } from '../credentials/vault.repository.ts'
import type { AgentEnv } from '../env.ts'
import { AvatarChoiceSchema } from '../avatar.ts'
import { sha256Hex } from '../lib/hash.ts'
import { listMcpCatalog } from '../mcp/registration/catalog.service.ts'
import {
  syncSyncedMcpServersToAgent,
  type ApprovedMcpServer,
} from '../mcp/registration/sync.service.ts'
import type {
  AgentPermissions,
  AgentSettings,
  AvatarChoice,
  CreateAgentOverrides,
} from '../protocol.ts'
import type { CreateAgentInput } from '../tools/create-agent.ts'
import { DisplayNameSchema, parseInput, SlugSchema } from '../validation.ts'
import { expandsPermissions } from './runtime/tool-permissions.ts'
import { stableArgsJson } from '../lib/stable-args-json.ts'

const InputSchema = v.strictObject({
  displayName: DisplayNameSchema,
  slug: v.optional(SlugSchema),
  systemPrompt: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(32_768))),
  avatar: v.optional(AvatarChoiceSchema),
  model: v.optional(v.strictObject({ provider: v.string(), modelId: v.string() })),
  permissions: v.optional(v.picklist(['standard', 'ask', 'web'])),
  extraTools: v.optional(v.array(v.string())),
})

type ChatAgentPlan =
  | {
      requestId: string
      displayName: string
      slug?: string
      avatar?: AvatarChoice
      settings: AgentSettings
      synced: ApprovedMcpServer[]
      summary: string
      elevation: boolean
      binding: string
      committed: false
    }
  | {
      committed: true
      synced: ApprovedMcpServer[]
      requestId: string
      displayName: string
    }

async function planAgentFromChat(
  env: AgentEnv,
  creatorId: string,
  creator: AgentSettings,
  value: unknown,
  taskId: string,
  overrides: CreateAgentOverrides = {},
): Promise<ChatAgentPlan> {
  const input = parseInput(InputSchema, value)
  const db = managementDb(env.MANAGEMENT_DB)
  const requestId = `chat-${(await sha256Hex(`${creatorId}:${taskId}`)).slice(0, 48)}`
  const audit = await auditByOpId(db, `agent.create:${requestId}`)
  if (audit) {
    const { approvedMcp = [] } = v.parse(
      v.object({ approvedMcp: v.optional(v.array(v.string())) }),
      JSON.parse(audit.detailJson),
    )
    const synced = approvedMcp.map((item) =>
      v.parse(
        v.object({
          serverId: v.string(),
          revision: v.number(),
          syncVersion: v.number(),
          catalogDigest: v.string(),
        }),
        JSON.parse(item),
      ),
    )
    return { committed: true, requestId, displayName: input.displayName, synced }
  }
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
  const choices = { standard: preset('standard'), ask: preset('ask'), web: preset('web') }
  if (input.extraTools?.some((name) => !choices.standard.tools.includes(name)))
    throw new TypeError('Unknown extra tool')
  const permissions = overrides.agentPermissions ?? input.permissions ?? 'standard'
  const settings = choices[permissions]
  const avatar = overrides.agentAvatar ?? input.avatar
  const catalog = await listMcpCatalog(db).catch(() => undefined)
  const synced = (catalog ?? [])
    .filter((server) => server.enabled && server.syncEnabled && server.catalogDigest !== null)
    .map(({ serverId, revision, syncVersion, catalogDigest }) => ({
      serverId,
      revision,
      syncVersion,
      catalogDigest,
    }))
    .sort((a, b) => a.serverId.localeCompare(b.serverId))
  if (input.slug !== undefined && (await findAgentBySlug(db, input.slug)))
    throw new TypeError(`slug ${input.slug} is taken`)
  return {
    requestId,
    displayName: input.displayName,
    ...(input.slug === undefined ? {} : { slug: input.slug }),
    ...(avatar && { avatar }),
    settings,
    synced,
    elevation: synced.length > 0 || expandsPermissions(creator, settings),
    binding: await sha256Hex(stableArgsJson({ choices, synced: catalog ? synced : null })),
    committed: false,
    summary: `New agent: model ${model.provider}/${model.modelId}, permissions ${permissions}.${synced.length ? ` Includes ${synced.length} synced MCP connection(s).` : ''}`,
  }
}

export async function checkAgentFromChat(
  env: AgentEnv,
  creatorId: string,
  creator: AgentSettings,
  input: unknown,
  taskId: string,
): Promise<{ detail: string; binding: string; committed: boolean; elevation?: boolean }> {
  const plan = await planAgentFromChat(env, creatorId, creator, input, taskId)
  if (plan.committed)
    return { detail: 'This task already created its agent.', binding: '', committed: true }
  return {
    detail: plan.summary,
    binding: plan.binding,
    committed: false,
    elevation: plan.elevation,
  }
}

export async function createAgentFromChat(
  env: AgentEnv,
  creatorId: string,
  creator: AgentSettings,
  input: CreateAgentInput,
  taskId: string,
  approved?: string,
  beforeCreate?: () => void,
  overrides?: CreateAgentOverrides,
): Promise<string> {
  const plan = await planAgentFromChat(env, creatorId, creator, input, taskId, overrides)
  if (!plan.committed && approved !== undefined && approved !== plan.binding)
    throw new TypeError(
      "create_agent_changed: this agent's model or tools changed after the operator approved; call create_agent again to ask for a new approval",
    )
  if (!plan.committed && approved === undefined && plan.elevation)
    throw new Error('approval_required')
  beforeCreate?.()
  const call: ManagementCall = {
    env,
    db: managementDb(env.MANAGEMENT_DB),
    models: createAgentModels(),
    source: 'system',
    now: Date.now(),
  }
  const current =
    !plan.committed && approved === undefined ? await getConfig(call, creatorId) : undefined
  if (
    current &&
    !plan.committed &&
    (!current.settings.tools.includes('create_agent') ||
      current.settings.toolPolicy?.create_agent !== 'allow' ||
      expandsPermissions(current.settings, plan.settings))
  )
    throw new Error('approval_required')
  const created = await createAgent(
    call,
    {
      requestId: plan.requestId,
      displayName: plan.displayName,
      ...(plan.committed
        ? {}
        : {
            ...(plan.slug === undefined ? {} : { slug: plan.slug }),
            ...(plan.avatar && { avatar: plan.avatar }),
            settings: plan.settings,
          }),
    },
    false,
    creatorId,
    beforeCreate,
    current?.version,
    approved !== undefined ? plan.synced.map((server) => JSON.stringify(server)) : undefined,
  )
  const attached: string[] = []
  if (plan.synced.length && created.status === 'active') {
    await syncSyncedMcpServersToAgent(call, env.CREDENTIAL_KEK_V1, created.agentId, {
      servers: plan.synced,
      attached,
    })
  }
  return JSON.stringify({
    agentId: created.agentId,
    displayName: created.displayName,
    ...(created.slug === undefined ? {} : { slug: created.slug }),
    status: created.status,
    ...(plan.synced.length ? { mcp: { planned: plan.synced.length, attached } } : {}),
  })
}
