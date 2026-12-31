import * as v from 'valibot'
import { auditByOpId } from '../control-plane/audit.service.ts'
import { defaultAgentSettings, parseSettings } from '../control-plane/config.ts'
import { managementDb } from '../control-plane/db.ts'
import { createAgentModels } from '../control-plane/models.ts'
import { createAgent, getConfig } from '../control-plane/workflows/agents.service.ts'
import type { ManagementCall } from '../control-plane/workflows/agents.service.ts'
import { findProviderCredential } from '../credentials/vault.repository.ts'
import type { AgentEnv } from '../env.ts'
import { AvatarChoiceSchema } from '../avatar.ts'
import { sha256Hex } from '../lib/hash.ts'
import { listMcpCatalog } from '../mcp/registration/catalog.service.ts'
import {
  holdsSyncedMcp,
  syncSyncedMcpServersToAgent,
  type ApprovedMcpServer,
} from '../mcp/registration/sync.service.ts'
import type {
  AgentPermissions,
  AgentSettings,
  AvatarChoice,
  CreateAgentOverrides,
} from '../protocol.ts'
import { MAX_INITIAL_RESERVATIONS, type CreateAgentInput } from '../tools/create-agent.ts'
import { errorText } from '../lib/errors.ts'
import { normalizeSchedule, ScheduleSchema } from './scheduling/schedule-spec.ts'
import { nextRun } from './scheduling/scheduling.service.ts'
import { DisplayNameSchema, parseInput } from '../validation.ts'
import type { RequestableAction } from './fleet.service.ts'
import { expandsPermissions, runsFreely } from './runtime/tool-permissions.ts'
import { stableArgsJson } from '../lib/stable-args-json.ts'

const InputSchema = v.strictObject({
  displayName: DisplayNameSchema,
  systemPrompt: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(32_768))),
  avatar: v.optional(AvatarChoiceSchema),
  model: v.optional(v.strictObject({ provider: v.string(), modelId: v.string() })),
  permissions: v.optional(v.picklist(['standard', 'ask', 'web'])),
  reservations: v.optional(
    v.pipe(
      v.array(
        v.strictObject({
          schedule: ScheduleSchema,
          instruction: v.pipe(v.string(), v.minLength(1), v.maxLength(16_000)),
          sessionMode: v.optional(v.picklist(['new', 'resume'])),
        }),
      ),
      v.maxLength(MAX_INITIAL_RESERVATIONS),
    ),
  ),
})

type ChatAgentPlan =
  | {
      requestId: string
      displayName: string
      avatar?: AvatarChoice
      settings: AgentSettings
      synced: ApprovedMcpServer[]
      summary: string
      elevation: boolean
      requestable?: RequestableAction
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
  const reservations = input.reservations ?? []
  for (const { schedule } of reservations) normalizeSchedule(schedule, Date.now())
  const model = input.model ?? creator.model
  const [credential, catalog] = await Promise.all([
    findProviderCredential(db, model.provider),
    listMcpCatalog(db).catch(() => undefined),
  ])
  if (credential?.status !== 'active')
    throw new Error(
      `credential_required: no ${model.provider} credential is registered; ask the operator to register one in Settings or choose another model`,
    )
  const models = createAgentModels()
  const modelName = models.getModel(model.provider, model.modelId)?.name ?? model.modelId
  const preset = (permissions: AgentPermissions) =>
    parseSettings(models, {
      ...defaultAgentSettings(env, permissions),
      model,
      ...(input.systemPrompt === undefined ? {} : { systemPrompt: input.systemPrompt }),
    })
  const choices = { standard: preset('standard'), ask: preset('ask'), web: preset('web') }
  const permissions = overrides.agentPermissions ?? input.permissions ?? 'standard'
  const settings = choices[permissions]
  const permissionLabel = { standard: '標準', ask: '毎回確認', web: 'ウェブのみ' }[permissions]
  const avatar = overrides.agentAvatar ?? input.avatar
  const addsTools = settings.tools.some((name) => !creator.tools.includes(name))
  const synced = (catalog ?? [])
    .filter((server) => server.enabled && server.syncEnabled && server.catalogDigest !== null)
    .map(({ serverId, revision, syncVersion, catalogDigest }) => ({
      serverId,
      revision,
      syncVersion,
      catalogDigest,
    }))
    .sort((a, b) => a.serverId.localeCompare(b.serverId))
  const expands = expandsPermissions(creator, settings)
  const within =
    !expands &&
    (reservations.length === 0 || runsFreely(creator, 'schedule_task')) &&
    (await Promise.all(synced.map(({ serverId }) => holdsSyncedMcp(db, creator, serverId)))).every(
      Boolean,
    )
  return {
    ...(within && {
      requestable: { creates: 'agent' as const, reserves: reservations.length > 0 },
    }),
    requestId,
    displayName: input.displayName,
    ...(avatar && { avatar }),
    settings,
    synced,
    elevation: synced.length > 0 || reservations.length > 0 || expands,
    binding: await sha256Hex(
      stableArgsJson({
        choices,
        synced: catalog ? synced : null,
        ...(reservations.length > 0 && { reservations }),
      }),
    ),
    committed: false,
    summary: `「${input.displayName}」を作成します。モデルは ${modelName}、提案された権限は「${permissionLabel}」です。${addsTools ? '作成元のエージェントにはない機能も使えます。' : ''}${synced.length ? `外部連携を${synced.length}件同期します。` : ''}${reservations.length ? `予約を${reservations.length}件追加します。` : ''}`,
  }
}

export async function checkAgentFromChat(
  env: AgentEnv,
  creatorId: string,
  creator: AgentSettings,
  input: unknown,
  taskId: string,
): Promise<{
  detail: string
  binding: string
  committed: boolean
  elevation?: boolean
  requestable?: RequestableAction
}> {
  const plan = await planAgentFromChat(env, creatorId, creator, input, taskId)
  if (plan.committed)
    return { detail: 'This task already created its agent.', binding: '', committed: true }
  return {
    detail: plan.summary,
    binding: plan.binding,
    committed: false,
    elevation: plan.elevation,
    ...(plan.requestable && { requestable: plan.requestable }),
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
  timezone?: string,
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
      ...(plan.committed ? {} : { settings: plan.settings }),
      ...(plan.committed
        ? {}
        : {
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
  const reservations =
    created.status === 'active'
      ? await reserveForNewAgent(env, created.agentId, input, plan.requestId, timezone)
      : []
  return JSON.stringify({
    agentId: created.agentId,
    displayName: created.displayName,
    status: created.status,
    ...(plan.synced.length ? { mcp: { planned: plan.synced.length, attached } } : {}),
    ...(reservations.length ? { reservations } : {}),
  })
}

async function reserveForNewAgent(
  env: AgentEnv,
  agentId: string,
  { reservations = [] }: CreateAgentInput,
  requestId: string,
  timezone?: string,
) {
  const agent = env.AGENTS.getByName(agentId)
  return Promise.all(
    reservations.map(async (reservation, i) => {
      const { instruction } = reservation
      try {
        const { status, nextDue } = await agent.manageScheduledTask({
          ...reservation,
          operation: 'create',
          sourceKey: `create-${requestId}-${i}`,
        })
        return { instruction, status, ...nextRun(nextDue, timezone) }
      } catch (error) {
        return { instruction, status: 'failed', error: errorText(error) }
      }
    }),
  )
}
