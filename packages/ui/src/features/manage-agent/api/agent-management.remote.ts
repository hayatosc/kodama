import { command, query } from '$app/server'
import * as v from 'valibot'
import { AvatarChoiceSchema } from '#entities/agent/index.js'
import { agentService } from '#shared/server/agent-service.server.js'
import { attempt } from '#shared/server/attempt.server.js'
import { HISTORY_PAGE } from '../model/agent.js'
import { DisplayName } from '../model/name.js'
import type { AgentSummary } from '@kodama/agents/protocol'

const AgentId = v.pipe(v.string(), v.uuid())
const PresetId = v.pipe(v.string(), v.regex(/^[a-z0-9-]{1,64}$/))
const Timezone = v.pipe(v.string(), v.minLength(1), v.maxLength(100))

const RequestId = v.pipe(v.string(), v.uuid())
const Version = v.pipe(v.number(), v.integer(), v.minValue(1))

export const adminAgents = query(() => attempt(() => agentService().listAgents()))

export const mainAgentState = query(() => attempt(() => agentService().getMainAgent()))

export const agentPresets = query(() => attempt(() => agentService().listAgentPresets()))

export const createAgent = command(
  v.strictObject({
    requestId: RequestId,
    displayName: DisplayName,
    avatar: v.optional(AvatarChoiceSchema),
  }),
  ({ requestId, displayName, avatar }) =>
    attempt(() =>
      agentService().createAgent({
        requestId,
        displayName,
        ...(avatar === undefined ? {} : { avatar }),
      }),
    ),
)

export const createAgentFromPreset = command(
  v.strictObject({
    requestId: RequestId,
    presetId: PresetId,
    displayName: v.optional(DisplayName),
    timezone: v.optional(Timezone),
  }),
  ({ requestId, presetId, displayName, timezone }) =>
    attempt(() =>
      agentService().createAgentFromPreset({
        requestId,
        presetId,
        ...(displayName === undefined ? {} : { displayName }),
        ...(timezone === undefined ? {} : { timezone }),
      }),
    ),
)

export const applyAgentPreset = command(
  v.object({
    agentId: AgentId,
    requestId: RequestId,
    presetId: PresetId,
    timezone: v.optional(Timezone),
  }),
  ({ agentId, requestId, presetId, timezone }) =>
    attempt(() =>
      agentService().applyAgentPreset(agentId, {
        requestId,
        presetId,
        ...(timezone === undefined ? {} : { timezone }),
      }),
    ),
)

export const agentConfig = query(AgentId, (agentId) =>
  attempt(async () => {
    const rpc = agentService()
    const agent = await rpc.getAgent(agentId)
    const removed = agent.status === 'deleting' || agent.status === 'deleted'
    const [config, history] = removed
      ? [undefined, []]
      : await Promise.all([
          rpc.getConfig(agentId),
          rpc.configHistory(agentId, { limit: HISTORY_PAGE }),
        ])
    return { agent, config, history }
  }),
)

export const rollbackConfig = command(
  v.strictObject({
    requestId: RequestId,
    agentId: AgentId,
    toVersion: Version,
    expectedVersion: Version,
  }),
  ({ agentId, ...request }) => attempt(() => agentService().rollbackConfig(agentId, request)),
)

export const renameAgent = command(
  v.strictObject({ agentId: AgentId, displayName: DisplayName }),
  ({ agentId, displayName }) => attempt(() => agentService().renameAgent(agentId, { displayName })),
)

export const setMainAgent = command(
  v.object({
    agentId: AgentId,
    expectedAgentId: v.optional(AgentId),
    expectedGeneration: v.pipe(v.number(), v.integer(), v.minValue(0)),
  }),
  ({ agentId, expectedAgentId, expectedGeneration }) =>
    attempt(() =>
      agentService().setMainAgent({
        agentId,
        ...(expectedAgentId === undefined ? {} : { expectedAgentId }),
        expectedGeneration,
      }),
    ),
)

export const setAgentAvatar = command(
  v.object({ agentId: AgentId, avatar: v.nullable(AvatarChoiceSchema) }),
  ({ agentId, avatar }) => attempt(() => agentService().setAgentAvatar(agentId, avatar)),
)

const LifecycleAction = v.picklist(['pause', 'resume', 'archive', 'restore', 'delete'])

export const moveAgent = command(
  v.object({ agentId: AgentId, action: LifecycleAction }),
  async ({ agentId, action }) => {
    const rpc = agentService()
    return attempt(async () => {
      let result: AgentSummary
      switch (action) {
        case 'pause':
          result = await rpc.pauseAgent(agentId)
          break
        case 'resume':
          result = await rpc.resumeAgent(agentId)
          break
        case 'archive':
          result = await rpc.archiveAgent(agentId)
          break
        case 'restore':
          result = await rpc.restoreAgent(agentId)
          break
        case 'delete':
          result = await rpc.deleteAgent(agentId)
          break
      }
      return result
    })
  },
)
